use std::sync::Arc;

use anyhow::{Result, bail};
use common_models::StringIdObject;
use database_models::prelude::{Review, Seen};
use dependent_progress_utils::{
    invalidate_seen_progress_cache, lock_metadata_progress, metadata_progress_update,
    validate_seen_episode_edit,
};
pub use dependent_progress_utils::{
    player_playback_checkpoint, record_player_playback, recover_player_playback,
    start_player_playback, update_metadata_progress,
};
use dependent_seen_utils::handle_after_metadata_seen_tasks;
use dependent_utility_utils::associate_user_with_entity;
use enum_models::EntityLot;
use futures::try_join;
use media_models::{
    MetadataProgressUpdateInput, SeenAnimeExtraInformation, SeenMangaExtraInformation,
    SeenPodcastExtraInformation, SeenShowExtraInformation, UpdateSeenItemInput,
};
use sea_orm::{ActiveModelTrait, ActiveValue, EntityTrait, IntoActiveModel, ModelTrait};
use supporting_service::SupportingService;
use traits::TraceOk;

pub async fn update_seen_item(
    ss: &Arc<SupportingService>,
    user_id: &String,
    input: UpdateSeenItemInput,
) -> Result<bool> {
    let Some(initial) = Seen::find_by_id(&input.seen_id).one(&ss.db).await? else {
        bail!("No seen found for this user and metadata");
    };
    if &initial.user_id != user_id {
        bail!("No seen found for this user and metadata");
    }
    let _guard = lock_metadata_progress(user_id, &initial.metadata_id).await;
    let Some(seen) = Seen::find_by_id(input.seen_id).one(&ss.db).await? else {
        bail!("No seen found for this user and metadata");
    };
    if &seen.user_id != user_id {
        bail!("No seen found for this user and metadata");
    }
    let previous_seen = seen.clone();
    let mut candidate = seen.clone();
    let mut seen = seen.into_active_model();
    if let Some(started_on) = input.started_on {
        seen.started_on = ActiveValue::Set(Some(started_on));
    }
    if let Some(finished_on) = input.finished_on {
        seen.finished_on = ActiveValue::Set(Some(finished_on));
    }
    if let Some(providers_consumed_on) = input.common.providers_consumed_on {
        seen.providers_consumed_on = ActiveValue::Set(providers_consumed_on);
    }
    if let Some(manual_time_spent) = input.common.manual_time_spent {
        seen.manual_time_spent = ActiveValue::Set(Some(manual_time_spent));
    }
    if input.common.show_season_number.is_some() || input.common.show_episode_number.is_some() {
        let show_ei = match (
            input.common.show_season_number,
            input.common.show_episode_number,
        ) {
            (Some(season), Some(episode)) => Some(SeenShowExtraInformation { season, episode }),
            _ => None,
        };
        candidate.show_extra_information = show_ei.clone();
        seen.show_extra_information = ActiveValue::Set(show_ei);
    }
    if input.common.anime_episode_number.is_some() {
        let anime = Some(SeenAnimeExtraInformation {
            episode: input.common.anime_episode_number,
        });
        candidate.anime_extra_information = anime.clone();
        seen.anime_extra_information = ActiveValue::Set(anime);
    }
    if input.common.manga_chapter_number.is_some() || input.common.manga_volume_number.is_some() {
        let manga = Some(SeenMangaExtraInformation {
            volume: input.common.manga_volume_number,
            chapter: input.common.manga_chapter_number,
        });
        candidate.manga_extra_information = manga.clone();
        seen.manga_extra_information = ActiveValue::Set(manga);
    }
    if let Some(episode) = input.common.podcast_episode_number {
        let podcast = Some(SeenPodcastExtraInformation { episode });
        candidate.podcast_extra_information = podcast.clone();
        seen.podcast_extra_information = ActiveValue::Set(podcast);
    }
    if let Some(review_id) = input.review_id {
        let (review, to_update_review_id) = match review_id.is_empty() {
            false => (
                Review::find_by_id(&review_id).one(&ss.db).await?,
                Some(review_id),
            ),
            true => (None, None),
        };
        if let Some(review_item) = review
            && &review_item.user_id != user_id
        {
            bail!("You cannot associate a review with a seen item that is not yours");
        }
        seen.review_id = ActiveValue::Set(to_update_review_id);
    }
    let episode_changed = previous_seen.show_extra_information != candidate.show_extra_information
        || previous_seen.anime_extra_information != candidate.anime_extra_information
        || previous_seen.manga_extra_information != candidate.manga_extra_information
        || previous_seen.podcast_extra_information != candidate.podcast_extra_information;
    if episode_changed {
        validate_seen_episode_edit(ss, &candidate).await?;
    }
    let seen = seen.update(&ss.db).await?;
    if episode_changed {
        invalidate_seen_progress_cache(ss, &previous_seen).await?;
    }
    handle_after_metadata_seen_tasks(seen, ss).await?;
    Ok(true)
}

pub async fn delete_seen_item(
    ss: &Arc<SupportingService>,
    user_id: &String,
    seen_id: String,
) -> Result<StringIdObject> {
    let initial = Seen::find_by_id(&seen_id).one(&ss.db).await?;
    let Some(initial) = initial.filter(|row| &row.user_id == user_id) else {
        bail!("This seen item does not exist for this user");
    };
    let _guard = lock_metadata_progress(user_id, &initial.metadata_id).await;
    let seen_item = Seen::find_by_id(seen_id).one(&ss.db).await?;
    let Some(si) = seen_item else {
        bail!("This seen item does not exist");
    };
    let cloned_seen = si.clone();
    if &si.user_id != user_id {
        bail!("This seen item does not belong to this user");
    }
    let seen_id = si.id.clone();
    let metadata_id = si.metadata_id.clone();
    invalidate_seen_progress_cache(ss, &si).await?;
    si.delete(&ss.db).await?;
    try_join!(
        handle_after_metadata_seen_tasks(cloned_seen, ss),
        associate_user_with_entity(user_id, &metadata_id, EntityLot::Metadata, ss)
    )?;
    Ok(StringIdObject { id: seen_id })
}

pub async fn bulk_metadata_progress_update(
    ss: &Arc<SupportingService>,
    user_id: &String,
    input: Vec<MetadataProgressUpdateInput>,
) -> Result<()> {
    for seen in input {
        metadata_progress_update(user_id, ss, seen).await.trace_ok();
    }
    Ok(())
}
