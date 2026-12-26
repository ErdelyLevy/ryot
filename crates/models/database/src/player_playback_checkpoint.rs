use async_trait::async_trait;
use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
#[sea_orm(table_name = "player_playback_checkpoint")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub seen_id: String,
    pub source_id: String,
    pub position_ms: i32,
    pub duration_ms: i32,
    #[sea_orm(column_type = "JsonBinary")]
    pub watched_ranges: serde_json::Value,
    pub episode_key: String,
    pub session_id: Option<String>,
    pub lease_version: i32,
    pub event_sequence: i32,
    pub lease_expires_at: Option<DateTimeUtc>,
    pub last_event_hash: Option<String>,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {
    #[sea_orm(
        belongs_to = "super::seen::Entity",
        from = "Column::SeenId",
        to = "super::seen::Column::Id",
        on_update = "Cascade",
        on_delete = "Cascade"
    )]
    Seen,
}

impl Related<super::seen::Entity> for Entity {
    fn to() -> RelationDef {
        Relation::Seen.def()
    }
}

#[async_trait]
impl ActiveModelBehavior for ActiveModel {}
