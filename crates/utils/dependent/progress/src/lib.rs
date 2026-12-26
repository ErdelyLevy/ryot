use std::{
    hash::{DefaultHasher, Hash, Hasher},
    sync::{Arc, LazyLock},
};

use anyhow::{Result, anyhow, bail};
use background_models::{ApplicationJob, LpApplicationJob};
use chrono::Utc;
use common_utils::ryot_log;
use database_models::{prelude::Seen, seen};
use dependent_details_utils::{ensure_user_can_view_entity, metadata_details};
use dependent_seen_utils::handle_after_metadata_seen_tasks;
use enum_models::{MediaLot, SeenState};
use media_models::{
    ImportOrExportMetadataItemSeen, MetadataProgressUpdateCacheInput, MetadataProgressUpdateChange,
    MetadataProgressUpdateChangeCreateNewCompletedInput, MetadataProgressUpdateCommonInput,
    MetadataProgressUpdateInput, MetadataProgressUpdateNewInProgressInput,
    MetadataProgressUpdateStartedAndFinishedOnDateInput,
    MetadataProgressUpdateStartedOrFinishedOnDateInput, SeenAnimeExtraInformation,
    SeenMangaExtraInformation, SeenPodcastExtraInformation, SeenShowExtraInformation,
};
use rust_decimal::{Decimal, dec};
use sea_orm::{
    ActiveModelTrait, ActiveValue, ColumnTrait, ConnectionTrait, EntityTrait, IntoActiveModel,
    QueryFilter, QueryOrder, prelude::DateTimeUtc,
};
use supporting_service::SupportingService;
use tokio::sync::{Mutex, MutexGuard};

#[derive(Debug)]
struct ExtraInformation {
    show_ei: Option<SeenShowExtraInformation>,
    anime_ei: Option<SeenAnimeExtraInformation>,
    manga_ei: Option<SeenMangaExtraInformation>,
    podcast_ei: Option<SeenPodcastExtraInformation>,
}

fn create_extra_information(
    media_lot: &MediaLot,
    payload: &MetadataProgressUpdateCommonInput,
) -> Result<ExtraInformation> {
    let show_ei = match media_lot {
        MediaLot::Show => {
            let season = payload
                .show_season_number
                .ok_or_else(|| anyhow!("Season number is required for show progress update"))?;
            let episode = payload
                .show_episode_number
                .ok_or_else(|| anyhow!("Episode number is required for show progress update"))?;
            Some(SeenShowExtraInformation { season, episode })
        }
        _ => None,
    };

    let podcast_ei = match media_lot {
        MediaLot::Podcast => {
            let episode = payload
                .podcast_episode_number
                .ok_or_else(|| anyhow!("Episode number is required for podcast progress update"))?;
            Some(SeenPodcastExtraInformation { episode })
        }
        _ => None,
    };

    let anime_ei = match media_lot {
        MediaLot::Anime => Some(SeenAnimeExtraInformation {
            episode: payload.anime_episode_number,
        }),
        _ => None,
    };

    let manga_ei = match media_lot {
        MediaLot::Manga => Some(SeenMangaExtraInformation {
            volume: payload.manga_volume_number,
            chapter: payload.manga_chapter_number,
        }),
        _ => None,
    };

    Ok(ExtraInformation {
        show_ei,
        anime_ei,
        manga_ei,
        podcast_ei,
    })
}

struct CommitInput<'a> {
    state: SeenState,
    progress: Decimal,
    user_id: &'a String,
    metadata_lot: MediaLot,
    metadata_id: &'a String,
    started_on: Option<DateTimeUtc>,
    finished_on: Option<DateTimeUtc>,
    payload: MetadataProgressUpdateCommonInput,
}

async fn commit(input: CommitInput<'_>, db: &impl ConnectionTrait) -> Result<seen::Model> {
    let extra_info = create_extra_information(&input.metadata_lot, &input.payload)?;

    let seen_insert = seen::ActiveModel {
        state: ActiveValue::Set(input.state),
        progress: ActiveValue::Set(input.progress),
        started_on: ActiveValue::Set(input.started_on),
        finished_on: ActiveValue::Set(input.finished_on),
        user_id: ActiveValue::Set(input.user_id.to_owned()),
        metadata_id: ActiveValue::Set(input.metadata_id.clone()),
        show_extra_information: ActiveValue::Set(extra_info.show_ei),
        anime_extra_information: ActiveValue::Set(extra_info.anime_ei),
        manga_extra_information: ActiveValue::Set(extra_info.manga_ei),
        podcast_extra_information: ActiveValue::Set(extra_info.podcast_ei),
        manual_time_spent: ActiveValue::Set(input.payload.manual_time_spent),
        providers_consumed_on: ActiveValue::Set(
            input.payload.providers_consumed_on.unwrap_or_default(),
        ),
        ..Default::default()
    };
    let resp = seen_insert.insert(db).await?;
    ryot_log!(debug, "Created new seen: {:?}", resp);
    Ok(resp)
}

// This only orders writes and collection reconciliation inside one process.
// Player starts also serialize across processes, independently of other writers.
static PROGRESS_LOCKS: LazyLock<[Mutex<()>; 256]> =
    LazyLock::new(|| std::array::from_fn(|_| Mutex::new(())));

pub async fn lock_metadata_progress(user_id: &str, metadata_id: &str) -> MutexGuard<'static, ()> {
    let mut hasher = DefaultHasher::new();
    (user_id, metadata_id).hash(&mut hasher);
    PROGRESS_LOCKS[(hasher.finish() as usize) % PROGRESS_LOCKS.len()]
        .lock()
        .await
}

fn is_open(item: &seen::Model) -> bool {
    matches!(item.state, SeenState::InProgress | SeenState::OnAHold)
}

async fn get_seen_history(
    user_id: &str,
    metadata_id: &str,
    db: &impl ConnectionTrait,
) -> Result<Vec<seen::Model>> {
    Ok(Seen::find()
        .filter(seen::Column::UserId.eq(user_id))
        .filter(seen::Column::MetadataId.eq(metadata_id))
        .order_by_desc(seen::Column::LastUpdatedOn)
        .order_by_desc(seen::Column::Id)
        .all(db)
        .await?)
}

async fn get_update_target(
    user_id: &str,
    metadata_id: &str,
    seen_id: Option<&str>,
    allow_closed_fallback: bool,
    ss: &Arc<SupportingService>,
) -> Result<seen::Model> {
    if let Some(seen_id) = seen_id {
        return Seen::find_by_id(seen_id)
            .filter(seen::Column::UserId.eq(user_id))
            .filter(seen::Column::MetadataId.eq(metadata_id))
            .one(&ss.db)
            .await?
            .ok_or_else(|| anyhow!("No seen found for this user and metadata"));
    }
    let history = get_seen_history(user_id, metadata_id, &ss.db).await?;
    let mut active = history.iter().filter(|item| is_open(item));
    if let Some(item) = active.next() {
        if active.next().is_some() {
            bail!("Multiple in-progress entries exist. Select a specific seen ID");
        }
        return Ok(item.clone());
    }
    if allow_closed_fallback
        && let Some(item) = history
            .into_iter()
            .find(|item| item.state != SeenState::Dropped)
    {
        return Ok(item);
    }
    bail!("No in progress seen found");
}

mod import;
pub use import::{commit_import_seen_item, invalidate_seen_progress_cache};
mod playback;
pub use playback::{
    player_playback_checkpoint, record_player_playback, recover_player_playback,
    start_player_playback,
};

pub async fn metadata_progress_update(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: MetadataProgressUpdateInput,
) -> Result<seen::Model> {
    let _guard = lock_metadata_progress(user_id, &input.metadata_id).await;
    metadata_progress_update_locked(user_id, ss, input, None, false).await
}

pub async fn update_metadata_progress(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: MetadataProgressUpdateInput,
) -> Result<seen::Model> {
    let is_update = matches!(
        &input.change,
        MetadataProgressUpdateChange::ChangeLatestInProgress(_)
            | MetadataProgressUpdateChange::ChangeLatestState(_)
    );
    if is_update && input.seen_id.is_none() {
        bail!("A seen ID is required to update an existing progress entry");
    }
    let _guard = lock_metadata_progress(user_id, &input.metadata_id).await;
    metadata_progress_update_locked(user_id, ss, input, None, true).await
}

pub async fn validate_seen_episode_edit(
    ss: &Arc<SupportingService>,
    candidate: &seen::Model,
) -> Result<()> {
    let meta = metadata_details(ss, &candidate.metadata_id).await?.response;
    let common = MetadataProgressUpdateCommonInput {
        show_season_number: candidate
            .show_extra_information
            .as_ref()
            .map(|show| show.season),
        show_episode_number: candidate
            .show_extra_information
            .as_ref()
            .map(|show| show.episode),
        anime_episode_number: candidate
            .anime_extra_information
            .as_ref()
            .and_then(|anime| anime.episode),
        manga_chapter_number: candidate
            .manga_extra_information
            .as_ref()
            .and_then(|manga| manga.chapter),
        manga_volume_number: candidate
            .manga_extra_information
            .as_ref()
            .and_then(|manga| manga.volume),
        podcast_episode_number: candidate
            .podcast_extra_information
            .as_ref()
            .map(|podcast| podcast.episode),
        ..Default::default()
    };
    validate_episode(&meta, &common)?;
    let extra = create_extra_information(&meta.lot, &common)?;
    if !import::matches_episode(candidate, &extra) {
        bail!("The episode fields do not match the requested media type");
    }
    if is_open(candidate) {
        reject_duplicate_open(
            &candidate.user_id,
            ss,
            &candidate.metadata_id,
            Some(&candidate.id),
            &extra,
        )
        .await?;
    }
    Ok(())
}

fn validate_episode(
    meta: &media_models::GraphqlMetadataDetails,
    payload: &MetadataProgressUpdateCommonInput,
) -> Result<()> {
    match meta.lot {
        MediaLot::Show => {
            let present = meta.show_specifics.as_ref().is_some_and(|show| {
                show.seasons.iter().any(|season| {
                    payload.show_season_number == Some(season.season_number)
                        && season.episodes.iter().any(|episode| {
                            payload.show_episode_number == Some(episode.episode_number)
                        })
                })
            });
            if !present {
                bail!("This season and episode do not belong to the requested show");
            }
        }
        MediaLot::Anime => {
            let episode = payload
                .anime_episode_number
                .filter(|number| *number > 0)
                .ok_or_else(|| anyhow!("A positive episode number is required for anime"))?;
            if meta
                .anime_specifics
                .as_ref()
                .and_then(|anime| anime.episodes)
                .is_some_and(|total| total > 0 && episode > total)
            {
                bail!("This episode does not belong to the requested anime");
            }
        }
        _ => {}
    }
    Ok(())
}

async fn metadata_progress_update_locked(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: MetadataProgressUpdateInput,
    initial_progress: Option<Decimal>,
    validate_new_episode: bool,
) -> Result<seen::Model> {
    let meta = metadata_details(ss, &input.metadata_id).await?.response;
    ensure_user_can_view_entity(meta.source, meta.created_by_user_id.as_ref(), Some(user_id))?;
    let seen_id = input.seen_id.as_deref();
    let (seen, notify_completion) = match input.change {
        MetadataProgressUpdateChange::ChangeLatestInProgress(progress) => {
            if progress < Decimal::ZERO {
                bail!("Progress must be non-negative");
            }
            let previous =
                get_update_target(user_id, &input.metadata_id, seen_id, false, ss).await?;
            let progress = progress.min(dec!(100));
            if previous.state == SeenState::Completed && progress == dec!(100) {
                handle_after_metadata_seen_tasks(previous.clone(), ss).await?;
                return Ok(previous);
            }
            if !is_open(&previous) {
                bail!("Only an open progress entry can be updated");
            }
            if previous.progress == progress
                && previous.state == SeenState::InProgress
                && progress < dec!(100)
            {
                handle_after_metadata_seen_tasks(previous.clone(), ss).await?;
                return Ok(previous);
            }
            let state = if progress == dec!(100) {
                SeenState::Completed
            } else {
                SeenState::InProgress
            };
            (
                set_seen_progress(previous, state, progress, &ss.db).await?,
                state == SeenState::Completed,
            )
        }
        MetadataProgressUpdateChange::ChangeLatestState(state) => {
            let previous =
                get_update_target(user_id, &input.metadata_id, seen_id, true, ss).await?;
            if previous.state == state {
                handle_after_metadata_seen_tasks(previous.clone(), ss).await?;
                return Ok(previous);
            }
            let progress = match state {
                SeenState::Completed => dec!(100),
                SeenState::InProgress | SeenState::OnAHold => previous.progress.min(dec!(99)),
                SeenState::Dropped => previous.progress,
            };
            if matches!(state, SeenState::InProgress | SeenState::OnAHold) {
                reject_duplicate_open(
                    user_id,
                    ss,
                    &input.metadata_id,
                    Some(&previous.id),
                    &extra_from_seen(&previous),
                )
                .await?;
            }
            (
                set_seen_progress(previous, state, progress, &ss.db).await?,
                state == SeenState::Completed,
            )
        }
        MetadataProgressUpdateChange::CreateNewInProgress(new) => {
            if seen_id.is_some() {
                bail!("A new progress entry must not include a seen ID");
            }
            if validate_new_episode {
                validate_episode(&meta, &new.data)?;
            }
            let extra = create_extra_information(&meta.lot, &new.data)?;
            reject_duplicate_open(user_id, ss, &input.metadata_id, None, &extra).await?;
            let row = commit(
                CommitInput {
                    user_id,
                    finished_on: None,
                    metadata_lot: meta.lot,
                    state: SeenState::InProgress,
                    metadata_id: &input.metadata_id,
                    payload: new.data,
                    progress: initial_progress
                        .unwrap_or_default()
                        .clamp(Decimal::ZERO, dec!(99.99)),
                    started_on: Some(new.started_on),
                },
                &ss.db,
            )
            .await?;
            (row, false)
        }
        MetadataProgressUpdateChange::CreateNewCompleted(new) => {
            if seen_id.is_some() {
                bail!("A new progress entry must not include a seen ID");
            }
            let (started_on, finished_on, payload) = completed_fields(new);
            if validate_new_episode {
                validate_episode(&meta, &payload)?;
            }
            let row = commit(
                CommitInput {
                    user_id,
                    payload,
                    started_on,
                    finished_on,
                    progress: dec!(100),
                    metadata_lot: meta.lot,
                    state: SeenState::Completed,
                    metadata_id: &input.metadata_id,
                },
                &ss.db,
            )
            .await?;
            (row, false)
        }
    };
    finish_seen_write(ss, &seen, notify_completion).await;
    Ok(seen)
}

async fn finish_seen_write(
    ss: &Arc<SupportingService>,
    seen: &seen::Model,
    notify_completion: bool,
) {
    if notify_completion {
        if let Err(error) = ss
            .perform_application_job(ApplicationJob::Lp(LpApplicationJob::HandleOnSeenComplete(
                seen.id.clone(),
            )))
            .await
        {
            ryot_log!(
                warn,
                "Could not queue completion for seen {}: {error:#}",
                seen.id
            );
        }
    }
    if let Err(error) = handle_after_metadata_seen_tasks(seen.clone(), ss).await {
        // The seen write succeeded, so returning a write failure could cause a retry
        // to insert another completed entry.
        ryot_log!(
            warn,
            "Could not reconcile collections for seen {}: {error:#}",
            seen.id
        );
    }
}

async fn set_seen_progress(
    previous: seen::Model,
    state: SeenState,
    progress: Decimal,
    db: &impl ConnectionTrait,
) -> Result<seen::Model> {
    let now = Utc::now();
    let finished_on = if state == SeenState::Completed {
        previous.finished_on.or(Some(now))
    } else {
        None
    };
    let mut updated_at = previous.updated_at.clone();
    updated_at.push(now);
    let mut update = previous.into_active_model();
    update.state = ActiveValue::Set(state);
    update.progress = ActiveValue::Set(progress);
    update.finished_on = ActiveValue::Set(finished_on);
    update.updated_at = ActiveValue::Set(updated_at);
    Ok(update.update(db).await?)
}

fn extra_from_seen(item: &seen::Model) -> ExtraInformation {
    ExtraInformation {
        show_ei: item.show_extra_information.clone(),
        anime_ei: item.anime_extra_information.clone(),
        manga_ei: item.manga_extra_information.clone(),
        podcast_ei: item.podcast_extra_information.clone(),
    }
}

async fn reject_duplicate_open(
    user_id: &str,
    ss: &Arc<SupportingService>,
    metadata_id: &str,
    exclude_id: Option<&str>,
    extra: &ExtraInformation,
) -> Result<()> {
    let rows = get_seen_history(user_id, metadata_id, &ss.db).await?;
    if rows.iter().any(|item| {
        Some(item.id.as_str()) != exclude_id
            && is_open(item)
            && import::matches_episode(item, extra)
    }) {
        bail!("An in-progress record already exists for this episode");
    }
    Ok(())
}

fn completed_fields(
    new: MetadataProgressUpdateChangeCreateNewCompletedInput,
) -> (
    Option<DateTimeUtc>,
    Option<DateTimeUtc>,
    MetadataProgressUpdateCommonInput,
) {
    match new {
        MetadataProgressUpdateChangeCreateNewCompletedInput::WithoutDates(common) => {
            (None, None, common)
        }
        MetadataProgressUpdateChangeCreateNewCompletedInput::StartedOnDate(input) => {
            (Some(input.timestamp), None, input.common)
        }
        MetadataProgressUpdateChangeCreateNewCompletedInput::FinishedOnDate(input) => {
            (None, Some(input.timestamp), input.common)
        }
        MetadataProgressUpdateChangeCreateNewCompletedInput::StartedAndFinishedOnDate(input) => (
            Some(input.started_on),
            Some(input.data.timestamp),
            input.data.common,
        ),
    }
}
