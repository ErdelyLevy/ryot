use async_graphql::{InputObject, SimpleObject};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, InputObject)]
pub struct PlayerPlaybackKeyInput {
    pub metadata_id: String,
    pub source_id: String,
    pub show_season_number: Option<i32>,
    pub show_episode_number: Option<i32>,
    pub anime_episode_number: Option<i32>,
}

#[derive(Debug, InputObject)]
pub struct PlayerPlaybackStartInput {
    pub key: PlayerPlaybackKeyInput,
    pub session_id: String,
    pub take_over: Option<bool>,
    pub restart: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, InputObject, SimpleObject)]
#[graphql(input_name = "PlayerPlaybackRangeInput")]
pub struct PlayerPlaybackRange {
    pub start_ms: i32,
    pub end_ms: i32,
}

#[derive(Debug, InputObject)]
pub struct PlayerPlaybackEventInput {
    pub key: PlayerPlaybackKeyInput,
    pub seen_id: String,
    pub session_id: String,
    pub lease_version: i32,
    pub sequence: i32,
    pub position_ms: i32,
    pub duration_ms: i32,
    pub watched_ranges: Vec<PlayerPlaybackRange>,
    pub release: Option<bool>,
}

#[derive(Debug, SimpleObject)]
pub struct PlayerPlaybackCheckpoint {
    pub seen_id: String,
    pub source_id: String,
    pub position_ms: i32,
    pub duration_ms: i32,
    pub watched_ranges: Vec<PlayerPlaybackRange>,
    pub lease_version: i32,
    pub event_sequence: i32,
    pub completed: bool,
}

#[derive(Debug, SimpleObject)]
pub struct PlayerPlaybackClaim {
    pub takeover_required: bool,
    pub checkpoint: PlayerPlaybackCheckpoint,
}
