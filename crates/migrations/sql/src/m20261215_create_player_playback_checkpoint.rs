use sea_orm_migration::prelude::*;

use super::m20230510_create_seen::Seen;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(Iden)]
enum PlayerPlaybackCheckpoint {
    Table,
    SeenId,
    SourceId,
    PositionMs,
    DurationMs,
    WatchedRanges,
    EpisodeKey,
    SessionId,
    LeaseVersion,
    EventSequence,
    LeaseExpiresAt,
    LastEventHash,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        use PlayerPlaybackCheckpoint as Checkpoint;

        manager
            .create_table(
                Table::create()
                    .table(Checkpoint::Table)
                    .col(
                        ColumnDef::new(Checkpoint::SeenId)
                            .text()
                            .not_null()
                            .primary_key(),
                    )
                    .col(ColumnDef::new(Checkpoint::SourceId).text().not_null())
                    .col(ColumnDef::new(Checkpoint::PositionMs).integer().not_null())
                    .col(ColumnDef::new(Checkpoint::DurationMs).integer().not_null())
                    .col(
                        ColumnDef::new(Checkpoint::WatchedRanges)
                            .json_binary()
                            .not_null(),
                    )
                    .col(ColumnDef::new(Checkpoint::EpisodeKey).text().not_null())
                    .col(ColumnDef::new(Checkpoint::SessionId).text())
                    .col(
                        ColumnDef::new(Checkpoint::LeaseVersion)
                            .integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(Checkpoint::EventSequence)
                            .integer()
                            .not_null(),
                    )
                    .col(ColumnDef::new(Checkpoint::LeaseExpiresAt).timestamp_with_time_zone())
                    .col(ColumnDef::new(Checkpoint::LastEventHash).text())
                    .foreign_key(
                        ForeignKey::create()
                            .name("player_playback_checkpoint_to_seen_foreign_key")
                            .from(Checkpoint::Table, Checkpoint::SeenId)
                            .to(Seen::Table, Seen::Id)
                            .on_delete(ForeignKeyAction::Cascade)
                            .on_update(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
