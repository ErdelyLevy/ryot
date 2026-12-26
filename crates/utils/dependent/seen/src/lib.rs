use std::{collections::HashSet, hash::Hash, sync::Arc};

use anyhow::{Result, anyhow};
use common_models::{ChangeCollectionToEntitiesInput, DefaultCollection, EntityToCollectionInput};
use common_utils::SHOW_SPECIAL_SEASON_NAMES;
use database_models::{
    collection, collection_to_entity, metadata,
    prelude::{Collection, CollectionToEntity, Metadata, Seen},
    seen,
};
use dependent_collection_utils::{add_entities_to_collection, remove_entities_from_collection};
use dependent_models::{ApplicationCacheKeyDiscriminants, ExpireCacheKeyInput};
use enum_models::{EntityLot, MediaLot, SeenState};
use rust_decimal::{Decimal, prelude::ToPrimitive};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder, QuerySelect};
use supporting_service::SupportingService;

pub async fn metadata_seen_history(
    user_id: &String,
    metadata_id: &String,
    ss: &Arc<SupportingService>,
) -> Result<Vec<seen::Model>> {
    let seen_items = Seen::find()
        .filter(seen::Column::UserId.eq(user_id))
        .filter(seen::Column::MetadataId.eq(metadata_id))
        .order_by_desc(seen::Column::LastUpdatedOn)
        .all(&ss.db)
        .await?;
    Ok(seen_items)
}

pub async fn is_metadata_finished_by_user(
    user_id: &String,
    metadata_id: &String,
    ss: &Arc<SupportingService>,
) -> Result<(bool, Vec<seen::Model>)> {
    let metadata = Metadata::find_by_id(metadata_id)
        .one(&ss.db)
        .await?
        .ok_or_else(|| anyhow!("Metadata not found"))?;
    let seen_history = metadata_seen_history(user_id, metadata_id, ss).await?;
    let is_finished = has_completed_metadata(&metadata, &seen_history);
    Ok((is_finished, seen_history))
}

fn covers_required_entries<T: Eq + Hash>(
    required: impl IntoIterator<Item = T>,
    completed: impl IntoIterator<Item = T>,
) -> bool {
    let mut required = required.into_iter().peekable();
    if required.peek().is_none() {
        return false;
    }
    let completed = completed.into_iter().collect::<HashSet<_>>();
    required.all(|entry| completed.contains(&entry))
}

fn has_completed_metadata(metadata: &metadata::Model, history: &[seen::Model]) -> bool {
    let mut completed = history
        .iter()
        .filter(|row| row.state == SeenState::Completed);
    match metadata.lot {
        MediaLot::Show => {
            let Some(show) = &metadata.show_specifics else {
                return false;
            };
            let required = show
                .seasons
                .iter()
                .filter(|s| {
                    s.season_number != 0 && !SHOW_SPECIAL_SEASON_NAMES.contains(&s.name.as_str())
                })
                .flat_map(|s| {
                    s.episodes
                        .iter()
                        .map(move |e| (s.season_number, e.episode_number))
                });
            let watched = completed.filter_map(|row| {
                row.show_extra_information
                    .as_ref()
                    .map(|entry| (entry.season, entry.episode))
            });
            covers_required_entries(required, watched)
        }
        MediaLot::Podcast => {
            let Some(podcast) = &metadata.podcast_specifics else {
                return false;
            };
            covers_required_entries(
                podcast.episodes.iter().map(|entry| entry.number),
                completed.filter_map(|row| {
                    row.podcast_extra_information
                        .as_ref()
                        .map(|entry| entry.episode)
                }),
            )
        }
        MediaLot::Anime => {
            let Some(total) = metadata.anime_specifics.as_ref().and_then(|a| a.episodes) else {
                return false;
            };
            covers_required_entries(
                1..=total,
                completed.filter_map(|row| row.anime_extra_information.as_ref()?.episode),
            )
        }
        MediaLot::Manga => {
            let Some(total) = metadata
                .manga_specifics
                .as_ref()
                .and_then(|m| m.chapters)
                .and_then(|c| c.to_u32())
            else {
                return false;
            };
            covers_required_entries(
                (1..=total).map(Decimal::from),
                completed
                    .filter_map(|row| Some(row.manga_extra_information.as_ref()?.chapter?.floor())),
            )
        }
        _ => completed.next().is_some(),
    }
}

pub async fn handle_after_metadata_seen_tasks(
    seen: seen::Model,
    ss: &Arc<SupportingService>,
) -> Result<()> {
    let add_entities_to_collection = |collection_name: &str| {
        add_entities_to_collection(
            &seen.user_id,
            ChangeCollectionToEntitiesInput {
                creator_user_id: seen.user_id.clone(),
                collection_name: collection_name.to_string(),
                entities: vec![EntityToCollectionInput {
                    entity_id: seen.metadata_id.clone(),
                    entity_lot: EntityLot::Metadata,
                    information: None,
                }],
            },
            ss,
        )
    };
    let remove_entities_from_collection = |collection_name: &str| {
        remove_entities_from_collection(
            &seen.user_id,
            ChangeCollectionToEntitiesInput {
                creator_user_id: seen.user_id.clone(),
                collection_name: collection_name.to_string(),
                entities: vec![EntityToCollectionInput {
                    entity_id: seen.metadata_id.clone(),
                    entity_lot: EntityLot::Metadata,
                    information: None,
                }],
            },
            ss,
        )
    };
    remove_entities_from_collection(&DefaultCollection::Watchlist.to_string()).await?;
    let metadata = Metadata::find_by_id(&seen.metadata_id)
        .one(&ss.db)
        .await?
        .ok_or_else(|| anyhow!("Metadata not found"))?;
    if matches!(
        metadata.lot,
        MediaLot::Podcast | MediaLot::Show | MediaLot::Anime | MediaLot::Manga
    ) {
        let history = metadata_seen_history(&seen.user_id, &seen.metadata_id, ss).await?;
        let finished = has_completed_metadata(&metadata, &history);
        let actively_watching = history.iter().any(|row| row.state == SeenState::InProgress);
        let between_episodes = !finished
            && history
                .first()
                .is_some_and(|row| row.state == SeenState::Completed);
        let in_progress = actively_watching || between_episodes;
        let completed_collection = DefaultCollection::Completed.to_string();
        let progress_collection = DefaultCollection::InProgress.to_string();
        let monitoring_collection = DefaultCollection::Monitoring.to_string();
        let memberships = CollectionToEntity::find()
            .inner_join(Collection)
            .filter(collection::Column::UserId.eq(&seen.user_id))
            .filter(collection_to_entity::Column::MetadataId.eq(&seen.metadata_id))
            .filter(collection::Column::Name.is_in([
                &completed_collection,
                &progress_collection,
                &monitoring_collection,
            ]))
            .select_only()
            .column(collection::Column::Name)
            .into_tuple::<String>()
            .all(&ss.db)
            .await?;
        for (collection, should_contain) in [
            (&completed_collection, finished),
            (&progress_collection, in_progress),
        ] {
            match (memberships.contains(collection), should_contain) {
                (false, true) => {
                    add_entities_to_collection(collection).await?;
                }
                (true, false) => {
                    remove_entities_from_collection(collection).await?;
                }
                _ => {}
            }
        }
        if in_progress && !memberships.contains(&monitoring_collection) {
            add_entities_to_collection(&monitoring_collection).await?;
        }
        return Ok(());
    }

    match seen.state {
        SeenState::InProgress => {
            for col in &[DefaultCollection::InProgress, DefaultCollection::Monitoring] {
                add_entities_to_collection(&col.to_string()).await.ok();
            }
        }
        SeenState::Dropped | SeenState::OnAHold => {
            remove_entities_from_collection(&DefaultCollection::InProgress.to_string())
                .await
                .ok();
        }
        SeenState::Completed => {
            add_entities_to_collection(&DefaultCollection::Completed.to_string())
                .await
                .ok();
            for col in &[DefaultCollection::InProgress, DefaultCollection::Monitoring] {
                remove_entities_from_collection(&col.to_string()).await.ok();
            }
        }
    };
    cache_service::expire_key(
        ss,
        ExpireCacheKeyInput::BySanitizedKey {
            user_id: Some(seen.user_id),
            key: ApplicationCacheKeyDiscriminants::UserCollectionContents,
        },
    )
    .await?;
    Ok(())
}
