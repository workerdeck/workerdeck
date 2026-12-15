// The session's MCP servers as the More menu's sheet draws them: the core's `McpView` fed one answer per call, so
// every call hands TSX the whole list.

use nsh_core::prelude::*;
use wd_native::{
    rest::{
        calls::{McpAction, get_session, mcp_action, mcp_servers},
        error::Answer,
    },
    vm::session_extras::{McpStatus, McpView, SessionExtras},
};

use crate::{gateways::Record, session::SessionView, sessions::answer};

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct McpList {
    /// The engine reports MCP servers at all.
    pub supported: bool,
    pub sections: Vec<McpSection>,
    /// The last refusal or failed read, as a sentence.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct McpSection {
    pub title: String,
    pub servers: Vec<McpServer>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct McpServer {
    pub name: String,
    pub status: String,
    /// `connected`, `failed`, `needs-auth`, `pending` or `other`, for the status tone.
    pub tint: String,
    /// "3 tools", for a connected server.
    pub tools: Option<String>,
    pub facts: Vec<McpFact>,
    /// What the engine lets the reader do: `reconnect`, `enable`, `disable`.
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct McpFact {
    pub label: String,
    pub value: String,
    pub alert: bool,
}

fn tint(status: McpStatus) -> &'static str {
    match status {
        McpStatus::Connected => "connected",
        McpStatus::Failed => "failed",
        McpStatus::NeedsAuth => "needs-auth",
        McpStatus::Pending => "pending",
        McpStatus::Other => "other",
    }
}

pub(crate) fn action_of(name: &str) -> Option<McpAction> {
    Some(match name {
        "reconnect" => McpAction::Reconnect,
        "enable" => McpAction::Enable,
        "disable" => McpAction::Disable,
        _ => return None,
    })
}

fn list(view: &McpView) -> McpList {
    let sections = view
        .sections()
        .into_iter()
        .map(|section| McpSection {
            title: section.title,
            servers: section
                .servers
                .into_iter()
                .map(|row| {
                    let detail = view.server(&row.name);
                    McpServer {
                        tint: tint(row.tint).to_owned(),
                        facts: detail
                            .as_ref()
                            .map(|d| d.facts.iter().map(|f| McpFact { label: f.label.clone(), value: f.value.clone(), alert: f.alert }).collect())
                            .unwrap_or_default(),
                        actions: detail.map(|d| d.actions.iter().map(|a| a.name().to_owned()).collect()).unwrap_or_default(),
                        name: row.name,
                        status: row.status,
                        tools: row.tools,
                    }
                })
                .collect(),
        })
        .collect();
    McpList { supported: true, sections, error: view.error().map(str::to_owned) }
}

// The session's capabilities decide whether there is a list and whether its servers take actions.
pub(crate) async fn servers(record: &Record, view: &SessionView, act: Option<(String, McpAction)>) -> Result<McpList, String> {
    let (status, _, body) = answer(record, get_session(&view.session_id)).await?;
    let extras = (status < 300).then(|| SessionExtras::read(&body)).flatten().ok_or("Could not read the session")?;
    if !extras.mcp {
        return Ok(McpList::default());
    }
    let mut mcp = McpView::new(extras.mcp_can_manage);
    let mut refetch = true;
    if let Some((server, action)) = act {
        let generation = i64::from(view.conversation.ok_or("The session is not attached")?);
        mcp.acting();
        let (status, kind, body) = answer(record, mcp_action(&view.session_id, &server, action, generation)).await?;
        refetch = mcp.action_answered(Answer::new(status, kind.as_deref(), &body));
    }
    if refetch {
        mcp.refreshing();
        let (status, kind, body) = answer(record, mcp_servers(&view.session_id)).await?;
        mcp.answered(Answer::new(status, kind.as_deref(), &body));
    }
    Ok(list(&mcp))
}
