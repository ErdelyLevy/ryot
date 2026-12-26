use chrono::TimeDelta;
use database_models::{
    player_playback_checkpoint as checkpoint, prelude::PlayerPlaybackCheckpoint as Checkpoint,
};
use media_models::{
    PlayerPlaybackCheckpoint, PlayerPlaybackClaim, PlayerPlaybackEventInput,
    PlayerPlaybackKeyInput, PlayerPlaybackRange, PlayerPlaybackStartInput,
};
use sea_orm::{IsolationLevel, QuerySelect, Statement, TransactionTrait};
use sha2::{Digest, Sha256};

use super::*;

const LEASE_SECONDS: i64 = 120;
const MAX_DURATION_MS: i32 = 604_800_000;
const MAX_RANGES: usize = 4096;

struct Episode {
    lot: MediaLot,
    key: String,
    common: MetadataProgressUpdateCommonInput,
    extra: ExtraInformation,
}

async fn episode_for(
    ss: &Arc<SupportingService>,
    user_id: &String,
    key: &PlayerPlaybackKeyInput,
) -> Result<Episode> {
    if key.source_id.trim().is_empty() || key.source_id.len() > 128 {
        bail!("Invalid playback source");
    }
    let meta = metadata_details(ss, &key.metadata_id).await?.response;
    ensure_user_can_view_entity(meta.source, meta.created_by_user_id.as_ref(), Some(user_id))?;
    let episode = match (
        meta.lot,
        key.show_season_number,
        key.show_episode_number,
        key.anime_episode_number,
    ) {
        (MediaLot::Movie, None, None, None) => "movie".to_owned(),
        (MediaLot::Show, Some(season), Some(episode), None) => format!("show:{season}:{episode}"),
        (MediaLot::Anime, None, None, Some(episode)) => format!("anime:{episode}"),
        _ => bail!("Playback episode fields do not match the selected title"),
    };
    let common = MetadataProgressUpdateCommonInput {
        show_season_number: key.show_season_number,
        show_episode_number: key.show_episode_number,
        anime_episode_number: key.anime_episode_number,
        ..Default::default()
    };
    validate_episode(&meta, &common)?;
    let extra = create_extra_information(&meta.lot, &common)?;
    Ok(Episode {
        lot: meta.lot,
        key: episode,
        common,
        extra,
    })
}

fn validate_session(session: &str) -> Result<()> {
    if !(16..=64).contains(&session.len())
        || !session
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        bail!("Invalid playback session");
    }
    Ok(())
}

fn ranges_from(model: &checkpoint::Model) -> Result<Vec<PlayerPlaybackRange>> {
    Ok(serde_json::from_value(model.watched_ranges.clone())?)
}

fn snapshot(model: checkpoint::Model, seen: &seen::Model) -> Result<PlayerPlaybackCheckpoint> {
    let watched_ranges = ranges_from(&model)?;
    Ok(PlayerPlaybackCheckpoint {
        seen_id: model.seen_id,
        source_id: model.source_id,
        position_ms: model.position_ms,
        duration_ms: model.duration_ms,
        watched_ranges,
        lease_version: model.lease_version,
        event_sequence: model.event_sequence,
        completed: seen.state == SeenState::Completed,
    })
}

fn empty_checkpoint(seen: &seen::Model, episode: &Episode, source: &str) -> checkpoint::Model {
    checkpoint::Model {
        seen_id: seen.id.clone(),
        source_id: source.to_owned(),
        position_ms: 0,
        duration_ms: 0,
        watched_ranges: serde_json::json!([]),
        episode_key: episode.key.clone(),
        session_id: None,
        lease_version: 0,
        event_sequence: 0,
        lease_expires_at: None,
        last_event_hash: None,
    }
}

fn select_seen(
    history: Vec<seen::Model>,
    episode: &Episode,
    restart: bool,
) -> Result<Option<seen::Model>> {
    let mut matching = history
        .into_iter()
        .filter(|row| import::matches_episode(row, &episode.extra));
    let mut active = matching.clone().filter(is_open);
    if let Some(selected) = active.next() {
        if active.next().is_some() {
            bail!("Multiple in-progress entries exist for this playback episode");
        }
        return Ok(Some(selected));
    }
    Ok((!restart)
        .then(|| matching.find(|row| row.state == SeenState::Completed))
        .flatten())
}

pub async fn player_playback_checkpoint(
    user_id: &String,
    ss: &Arc<SupportingService>,
    key: PlayerPlaybackKeyInput,
) -> Result<Option<PlayerPlaybackCheckpoint>> {
    let _guard = lock_metadata_progress(user_id, &key.metadata_id).await;
    let episode = episode_for(ss, user_id, &key).await?;
    let Some(seen) = select_seen(
        get_seen_history(user_id, &key.metadata_id, &ss.db).await?,
        &episode,
        false,
    )?
    else {
        return Ok(None);
    };
    if let Some(model) = Checkpoint::find_by_id(&seen.id).one(&ss.db).await?
        && model.episode_key == episode.key
    {
        return Ok(Some(snapshot(model, &seen)?));
    }
    if seen.state == SeenState::Completed {
        return Ok(Some(snapshot(
            empty_checkpoint(&seen, &episode, &key.source_id),
            &seen,
        )?));
    }
    Ok(None)
}

/// Recover a claim whose response was lost, without acquiring or extending a lease.
pub async fn recover_player_playback(
    user_id: &String,
    ss: &Arc<SupportingService>,
    key: PlayerPlaybackKeyInput,
    session_id: String,
) -> Result<Option<PlayerPlaybackCheckpoint>> {
    validate_session(&session_id)?;
    let _guard = lock_metadata_progress(user_id, &key.metadata_id).await;
    let episode = episode_for(ss, user_id, &key).await?;
    let Some(selected) = select_seen(
        get_seen_history(user_id, &key.metadata_id, &ss.db).await?,
        &episode,
        false,
    )?
    else {
        return Ok(None);
    };
    if selected.state != SeenState::InProgress {
        return Ok(None);
    }
    let tx = ss.db.begin().await?;
    let seen = locked_seen(&tx, user_id, &key, &selected.id, &episode).await?;
    let model = Checkpoint::find_by_id(&seen.id)
        .lock_exclusive()
        .one(&tx)
        .await?;
    let recovered = match model {
        Some(model)
            if seen.state == SeenState::InProgress
                && model.episode_key == episode.key
                && model.source_id == key.source_id
                && model.session_id.as_deref() == Some(session_id.as_str())
                && model.lease_version > 0
                && model.lease_expires_at.is_some() =>
        {
            // An expired lease can still record until a new generation claims it.
            // A released lease retains its session ID but cannot record new events.
            Some(snapshot(model, &seen)?)
        }
        _ => None,
    };
    tx.commit().await?;
    Ok(recovered)
}

pub async fn start_player_playback(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: PlayerPlaybackStartInput,
) -> Result<PlayerPlaybackClaim> {
    validate_session(&input.session_id)?;
    let _guard = lock_metadata_progress(user_id, &input.key.metadata_id).await;
    let episode = episode_for(ss, user_id, &input.key).await?;
    // No seen row exists to lock on first play. Read history in a separate
    // READ COMMITTED statement so a waiting start sees the prior claim.
    let tx = ss.db.begin_with_config(Some(IsolationLevel::ReadCommitted), None).await?;
    tx.execute(Statement::from_sql_and_values(
        tx.get_database_backend(),
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [user_id.as_str().into(), input.key.metadata_id.as_str().into()],
    ))
    .await?;
    let restart = input.restart.unwrap_or(false);
    let selected = select_seen(
        get_seen_history(user_id, &input.key.metadata_id, &tx).await?,
        &episode,
        restart,
    )?;
    let (mut seen, mut seen_changed) = if let Some(selected) = selected {
        (
            locked_seen(&tx, user_id, &input.key, &selected.id, &episode).await?,
            false,
        )
    } else {
        (
            commit(
                CommitInput {
                    state: SeenState::InProgress,
                    progress: Decimal::ZERO,
                    user_id,
                    metadata_lot: episode.lot,
                    metadata_id: &input.key.metadata_id,
                    started_on: Some(Utc::now()),
                    finished_on: None,
                    payload: episode.common.clone(),
                },
                &tx,
            )
            .await?,
            true,
        )
    };
    let existing = Checkpoint::find_by_id(&seen.id)
        .lock_exclusive()
        .one(&tx)
        .await?;
    let now = Utc::now();
    let expires = now + TimeDelta::seconds(LEASE_SECONDS);
    let same_episode = existing
        .as_ref()
        .is_some_and(|row| row.episode_key == episode.key);
    let mut model = existing
        .clone()
        .unwrap_or_else(|| empty_checkpoint(&seen, &episode, &input.key.source_id));
    if seen.state == SeenState::Completed {
        if !same_episode {
            model = empty_checkpoint(&seen, &episode, &input.key.source_id);
        }
        tx.commit().await?;
        return Ok(PlayerPlaybackClaim {
            takeover_required: false,
            checkpoint: snapshot(model, &seen)?,
        });
    }
    if !is_open(&seen) {
        bail!("The playback entry is no longer open");
    }
    let active_lease = same_episode && model.lease_expires_at.is_some_and(|until| until > now);
    let same_session = same_episode
        && model.session_id.as_deref() == Some(input.session_id.as_str())
        && model.source_id == input.key.source_id;
    if active_lease
        && !same_session
        && model.session_id.as_deref() != Some(input.session_id.as_str())
        && !input.take_over.unwrap_or(false)
    {
        tx.commit().await?;
        return Ok(PlayerPlaybackClaim {
            takeover_required: true,
            checkpoint: snapshot(model, &seen)?,
        });
    }
    // Retrying the claim for an active session keeps the exact sequence and
    // checkpoint even when the initial claim was an explicit restart.
    if !same_session || !active_lease {
        let reset = restart && !same_session;
        if reset || !same_episode || model.source_id != input.key.source_id {
            model.position_ms = 0;
            model.duration_ms = 0;
            model.watched_ranges = serde_json::json!([]);
        }
        model.episode_key = episode.key;
        model.source_id = input.key.source_id;
        model.session_id = Some(input.session_id);
        model.lease_version = model
            .lease_version
            .checked_add(1)
            .ok_or_else(|| anyhow!("Playback lease limit reached"))?;
        model.event_sequence = 0;
        model.last_event_hash = None;
        if reset || seen.state == SeenState::OnAHold {
            let progress = if reset { Decimal::ZERO } else { seen.progress };
            seen = set_seen_progress(seen, SeenState::InProgress, progress, &tx).await?;
            seen_changed = true;
        }
    }
    model.lease_expires_at = Some(expires);
    let model = persist_checkpoint(model, existing.is_some(), &tx).await?;
    tx.commit().await?;
    if seen_changed {
        finish_seen_write(ss, &seen, false).await;
    }
    Ok(PlayerPlaybackClaim {
        takeover_required: false,
        checkpoint: snapshot(model, &seen)?,
    })
}

async fn locked_seen(
    db: &impl ConnectionTrait,
    user_id: &str,
    key: &PlayerPlaybackKeyInput,
    seen_id: &str,
    episode: &Episode,
) -> Result<seen::Model> {
    let row = Seen::find_by_id(seen_id)
        .filter(seen::Column::UserId.eq(user_id))
        .filter(seen::Column::MetadataId.eq(key.metadata_id.as_str()))
        .lock_exclusive()
        .one(db)
        .await?
        .ok_or_else(|| anyhow!("This playback entry was removed or is unavailable"))?;
    if !import::matches_episode(&row, &episode.extra) {
        bail!("The selected episode no longer matches the playback entry");
    }
    Ok(row)
}

fn normalize_ranges(
    mut ranges: Vec<PlayerPlaybackRange>,
    duration: i32,
) -> Result<Vec<PlayerPlaybackRange>> {
    ranges.sort_unstable_by_key(|range| range.start_ms);
    let mut merged: Vec<PlayerPlaybackRange> = Vec::new();
    for mut range in ranges {
        range.end_ms = range.end_ms.min(duration);
        if range.start_ms >= range.end_ms {
            continue;
        }
        if let Some(last) = merged.last_mut()
            && range.start_ms <= last.end_ms
        {
            last.end_ms = last.end_ms.max(range.end_ms);
        } else {
            merged.push(range);
        }
    }
    if merged.len() > MAX_RANGES {
        bail!("Too many disjoint playback ranges");
    }
    Ok(merged)
}

async fn persist_checkpoint(
    model: checkpoint::Model,
    exists: bool,
    db: &impl ConnectionTrait,
) -> Result<checkpoint::Model> {
    let active = checkpoint::ActiveModel {
        seen_id: ActiveValue::Set(model.seen_id),
        source_id: ActiveValue::Set(model.source_id),
        position_ms: ActiveValue::Set(model.position_ms),
        duration_ms: ActiveValue::Set(model.duration_ms),
        watched_ranges: ActiveValue::Set(model.watched_ranges),
        episode_key: ActiveValue::Set(model.episode_key),
        session_id: ActiveValue::Set(model.session_id),
        lease_version: ActiveValue::Set(model.lease_version),
        event_sequence: ActiveValue::Set(model.event_sequence),
        lease_expires_at: ActiveValue::Set(model.lease_expires_at),
        last_event_hash: ActiveValue::Set(model.last_event_hash),
    };
    if exists {
        Ok(active.update(db).await?)
    } else {
        Ok(active.insert(db).await?)
    }
}

pub async fn record_player_playback(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: PlayerPlaybackEventInput,
) -> Result<PlayerPlaybackCheckpoint> {
    validate_session(&input.session_id)?;
    let release = input.release.unwrap_or(false);
    if input.sequence <= 0
        || !(1..=MAX_DURATION_MS).contains(&input.duration_ms)
        || !(0..=input.duration_ms).contains(&input.position_ms)
        || input.watched_ranges.len() > MAX_RANGES
        || input
            .watched_ranges
            .iter()
            .any(|r| r.start_ms < 0 || r.end_ms > input.duration_ms || r.start_ms >= r.end_ms)
    {
        bail!("Invalid playback position, sequence or watched ranges");
    }
    let event = serde_json::to_vec(&(
        input.position_ms,
        input.duration_ms,
        &input.watched_ranges,
        release,
    ))?;
    let hash = format!("{:x}", Sha256::digest(event));
    let _guard = lock_metadata_progress(user_id, &input.key.metadata_id).await;
    let episode = episode_for(ss, user_id, &input.key).await?;
    let tx = ss.db.begin().await?;
    let seen = locked_seen(&tx, user_id, &input.key, &input.seen_id, &episode).await?;
    let mut model = Checkpoint::find_by_id(&seen.id)
        .lock_exclusive()
        .one(&tx)
        .await?
        .ok_or_else(|| anyhow!("This playback entry has no active session"))?;
    if model.episode_key != episode.key
        || model.source_id != input.key.source_id
        || model.lease_version != input.lease_version
        || model.session_id.as_deref() != Some(&input.session_id)
    {
        bail!("Playback control has moved to another session");
    }
    if input.sequence == model.event_sequence
        && model.last_event_hash.as_deref() == Some(hash.as_str())
    {
        tx.commit().await?;
        // A retry can repair projections if the original response was lost
        // after commit but before the collection update.
        finish_seen_write(ss, &seen, false).await;
        return snapshot(model, &seen);
    }
    let now = Utc::now();
    // Expiration lets a new claimant bypass confirmation. An old event can
    // recover only while its generation still owns the entry. A release or
    // takeover always prevents further events from that generation.
    if model.lease_expires_at.is_none() {
        bail!("The playback lease was released");
    }
    if model.event_sequence.checked_add(1) != Some(input.sequence) {
        bail!("Playback update is out of sequence");
    }
    if seen.state != SeenState::InProgress {
        bail!("The playback entry was changed in Ryot");
    }
    if model.duration_ms > 0 && (model.duration_ms - input.duration_ms).abs() > 1000 {
        bail!("The playback duration changed for this source");
    }
    let mut ranges = ranges_from(&model)?;
    ranges.extend(input.watched_ranges);
    let ranges = normalize_ranges(ranges, input.duration_ms)?;
    let watched: i64 = ranges
        .iter()
        .map(|r| i64::from(r.end_ms - r.start_ms))
        .sum();
    let complete = watched * 100 >= i64::from(input.duration_ms) * 90;
    let measured = (Decimal::from(watched) * dec!(100) / Decimal::from(input.duration_ms))
        .round_dp_with_strategy(2, rust_decimal::RoundingStrategy::ToZero);
    let progress = if complete {
        dec!(100)
    } else {
        seen.progress.max(measured).min(dec!(99.99))
    };
    let seen_changed = complete || seen.progress != progress;
    let seen = if seen_changed {
        let state = if complete {
            SeenState::Completed
        } else {
            SeenState::InProgress
        };
        set_seen_progress(seen, state, progress, &tx).await?
    } else {
        seen
    };
    model.position_ms = input.position_ms;
    model.duration_ms = input.duration_ms;
    model.watched_ranges = serde_json::to_value(ranges)?;
    model.event_sequence = input.sequence;
    model.last_event_hash = Some(hash);
    model.lease_expires_at =
        (!release && !complete).then_some(now + TimeDelta::seconds(LEASE_SECONDS));
    let model = persist_checkpoint(model, true, &tx).await?;
    tx.commit().await?;
    finish_seen_write(ss, &seen, complete).await;
    snapshot(model, &seen)
}
