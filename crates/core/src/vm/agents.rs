use crate::rest::AgentRef;
use serde::{Deserialize, Serialize};

pub const AGENT_SLEEP_AFTER_MS_DEFAULT: f64 = 15.0 * 60_000.0;

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamContext {
    #[serde(default)]
    pub lead_name: Option<String>,
    #[serde(default)]
    pub lead_gateway: Option<String>,
    #[serde(default)]
    pub leads: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TeamRole {
    Lead,
    Member,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerParty {
    #[serde(default)]
    pub agent: Option<AgentRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerOps {
    pub list: bool,
    pub send: bool,
    pub peek: bool,
    pub reset: bool,
}

const NO_OPS: PeerOps = PeerOps { list: false, send: false, peek: false, reset: false };

pub fn team_reaches(from: Option<&AgentRef>, to: Option<&AgentRef>) -> bool {
    if let Some(lead) = to.and_then(|to| to.lead.as_ref()) {
        return from.is_some_and(|from| &from.id == lead || from.lead.as_ref() == Some(lead));
    }
    if let Some(lead) = from.and_then(|from| from.lead.as_ref()) {
        return to.is_some_and(|to| &to.id == lead);
    }
    true
}

pub fn peer_ops(from: &PeerParty, to: &PeerParty) -> PeerOps {
    let (from, to) = (from.agent.as_ref(), to.agent.as_ref());
    if !team_reaches(from, to) {
        return NO_OPS;
    }
    let reset = matches!((from, to.and_then(|to| to.lead.as_ref())), (Some(from), Some(lead)) if *lead == from.id);
    PeerOps { list: true, send: true, peek: true, reset }
}
