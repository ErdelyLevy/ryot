use async_graphql::{Context, Object, Result};
use common_models::StringIdObject;
use database_models::seen;
use media_models::{
    GraphqlCalendarEvent, GroupedCalendarEvent, MetadataProgressUpdateInput,
    PlayerPlaybackCheckpoint, PlayerPlaybackClaim, PlayerPlaybackEventInput,
    PlayerPlaybackKeyInput, PlayerPlaybackStartInput, UpdateSeenItemInput, UserCalendarEventInput,
    UserUpcomingCalendarEventInput,
};
use traits::GraphqlDependencyInjector;

#[derive(Default)]
pub struct MiscellaneousTrackingQueryResolver;

impl GraphqlDependencyInjector for MiscellaneousTrackingQueryResolver {}

#[Object]
impl MiscellaneousTrackingQueryResolver {
    /// Read the last playback checkpoint for a title or a specific episode.
    async fn player_playback_checkpoint(
        &self,
        gql_ctx: &Context<'_>,
        key: PlayerPlaybackKeyInput,
    ) -> Result<Option<PlayerPlaybackCheckpoint>> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_progress_service::player_playback_checkpoint(&user_id, service, key)
                .await?,
        )
    }

    /// Recover an existing playback session without claiming or extending its lease.
    async fn recover_player_playback(
        &self,
        gql_ctx: &Context<'_>,
        key: PlayerPlaybackKeyInput,
        session_id: String,
    ) -> Result<Option<PlayerPlaybackCheckpoint>> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_progress_service::recover_player_playback(&user_id, service, key, session_id)
                .await?,
        )
    }

    /// Get calendar events for a user between a given date range.
    async fn user_calendar_events(
        &self,
        gql_ctx: &Context<'_>,
        input: UserCalendarEventInput,
    ) -> Result<Vec<GroupedCalendarEvent>> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(miscellaneous_calendar_service::user_calendar_events(user_id, input, service).await?)
    }

    /// Get upcoming calendar events for the given filter.
    async fn user_upcoming_calendar_events(
        &self,
        gql_ctx: &Context<'_>,
        input: UserUpcomingCalendarEventInput,
    ) -> Result<Vec<GraphqlCalendarEvent>> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_calendar_service::user_upcoming_calendar_events(service, user_id, input)
                .await?,
        )
    }
}

#[derive(Default)]
pub struct MiscellaneousTrackingMutationResolver;

impl GraphqlDependencyInjector for MiscellaneousTrackingMutationResolver {
    fn is_mutation(&self) -> bool {
        true
    }
}

#[Object]
impl MiscellaneousTrackingMutationResolver {
    /// Claim the active playback attempt, prompting before replacing another session.
    async fn start_player_playback(
        &self,
        gql_ctx: &Context<'_>,
        input: PlayerPlaybackStartInput,
    ) -> Result<PlayerPlaybackClaim> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(miscellaneous_progress_service::start_player_playback(&user_id, service, input).await?)
    }

    /// Save a sequenced playback event against the selected episode and current lease.
    async fn record_player_playback(
        &self,
        gql_ctx: &Context<'_>,
        input: PlayerPlaybackEventInput,
    ) -> Result<PlayerPlaybackCheckpoint> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_progress_service::record_player_playback(&user_id, service, input)
                .await?,
        )
    }

    /// Create a progress entry or update one specific entry, returning the persisted row.
    async fn update_metadata_progress(
        &self,
        gql_ctx: &Context<'_>,
        input: MetadataProgressUpdateInput,
    ) -> Result<seen::Model> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_progress_service::update_metadata_progress(&user_id, service, input)
                .await?,
        )
    }

    /// Delete a seen item from a user's history.
    async fn delete_seen_item(
        &self,
        gql_ctx: &Context<'_>,
        seen_id: String,
    ) -> Result<StringIdObject> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(miscellaneous_progress_service::delete_seen_item(service, &user_id, seen_id).await?)
    }

    /// Update the attributes of a seen item.
    async fn update_seen_item(
        &self,
        gql_ctx: &Context<'_>,
        input: UpdateSeenItemInput,
    ) -> Result<bool> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(miscellaneous_progress_service::update_seen_item(service, &user_id, input).await?)
    }

    /// Deploy job to update progress of media items in bulk. For seen items in progress,
    /// progress is updated only if it has actually changed.
    async fn deploy_bulk_metadata_progress_update(
        &self,
        gql_ctx: &Context<'_>,
        input: Vec<MetadataProgressUpdateInput>,
    ) -> Result<bool> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(
            miscellaneous_service::deploy_bulk_metadata_progress_update(service, user_id, input)
                .await?,
        )
    }
}
