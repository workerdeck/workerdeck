use super::session_list::{SessionRow, session_state};
use crate::rest::{AgentRef, SessionInfo};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteGateway {
    pub gateway: String,
    pub online: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unpaired: Option<bool>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshRow {
    gateway_id: String,
    #[serde(flatten)]
    remote: RemoteGateway,
    agent: Option<AgentRef>,
    session: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshHost {
    pub host_id: String,
    pub host_name: String,
    pub local: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pair {
    gateway_id: String,
    name: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshReport {
    gateway_id: Option<String>,
    pairs: Vec<Pair>,
    #[serde(default)]
    rows: Vec<MeshRow>,
}

impl MeshReport {
    pub fn decode(pairs: &str, rows: &str) -> Option<Self> {
        #[derive(Deserialize)]
        struct Rows {
            rows: Vec<MeshRow>,
        }
        let mut report: Self = serde_json::from_str(pairs).ok()?;
        report.rows = serde_json::from_str::<Rows>(rows).ok()?.rows;
        Some(report)
    }
    fn label(&self, id: &str) -> Option<String> {
        let pair = self.pairs.iter().find(|p| p.gateway_id == id)?;
        let clash = self.pairs.iter().any(|p| p.gateway_id != id && p.name.to_lowercase() == pair.name.to_lowercase());
        Some(if clash { format!("{} ({})", pair.name, super::text::utf16_prefix(id, 4)) } else { pair.name.clone() })
    }
}

pub fn split_qualified(id: &str) -> Option<(&str, &str)> {
    id.split_once(':').filter(|(host, id)| !host.is_empty() && !id.is_empty())
}

pub fn mesh_session_rows(mesh: &[MeshRow], host: &MeshHost, held: &HashSet<String>) -> Vec<SessionRow> {
    let online: HashSet<_> = mesh.iter().filter(|r| r.remote.online).filter_map(|r| r.agent.as_ref().map(|a| &a.id)).collect();
    mesh.iter()
        .filter_map(|r| {
            let agent = r.agent.as_ref()?;
            if held.contains(&r.gateway_id) || (!r.remote.online && online.contains(&agent.id)) {
                return None;
            }
            let s = &r.session;
            let project = s.get("project").map(|name| json!({"name":name,"root":s.get("projectRoot").unwrap_or(&s["cwd"])}));
            let info: SessionInfo = serde_json::from_value(json!({
            "id":s["id"],"cwd":s["cwd"],"agent":agent,
            "status":if r.remote.online{s["status"].clone()}else{json!("idle")},
            "pendingPermissionCount":if r.remote.online{s["pendingPermissionCount"].clone()}else{json!(0)},
            "createdAt":s.get("lastActivityAt").unwrap_or(&json!(0)),"lastSeq":0,
            "project":project,"engine":s["engine"],"model":s["model"],"title":s["title"],
            "contextUsage":s["contextUsage"],"lastActivityAt":s["lastActivityAt"],
            "fresh":if r.remote.online && s["fresh"] == json!(true){json!(true)}else{Value::Null}
            }))
            .ok()?;
            Some(SessionRow {
                host_id: host.host_id.clone(),
                host_name: host.host_name.clone(),
                local: host.local,
                adapter: s["engine"].as_str().unwrap_or("claude").into(),
                state: session_state(&info),
                info,
                unseen: 0,
                members: None,
                team_state: None,
                context: None,
                gateway_id: Some(r.gateway_id.clone()),
                remote: Some(r.remote.clone()),
                lead_gateway: None,
            })
        })
        .collect()
}

pub fn mesh_list_rows(mut rows: Vec<SessionRow>, hosts: &[MeshHost], mesh: &HashMap<&str, &MeshReport>) -> Vec<SessionRow> {
    let held = hosts.iter().filter_map(|h| mesh.get(h.host_id.as_str())?.gateway_id.clone()).collect();
    for row in &mut rows {
        let report = mesh.get(row.host_id.as_str());
        row.gateway_id = report.and_then(|m| m.gateway_id.clone());
        if let Some(agent) = &row.info.agent
            && let Some((id, _)) = agent.lead.as_deref().and_then(split_qualified)
        {
            row.lead_gateway =
                report.and_then(|m| m.label(id)).or_else(|| agent.lead_gateway.clone()).or_else(|| report.map(|_| id.to_owned()));
        }
    }
    for host in hosts {
        if let Some(report) = mesh.get(host.host_id.as_str()) {
            rows.extend(mesh_session_rows(&report.rows, host, &held));
        }
    }
    rows
}
