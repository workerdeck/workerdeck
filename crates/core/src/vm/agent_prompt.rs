use crate::rest::PermissionMode;
use crate::vm::{
    pickers::mode_label,
    text::{is_js_space, js_trim},
};
use serde::Serialize;
use serde_json::Value;

pub const PREVIEW_LINES: u32 = 12;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCreate {
    pub name: String,
    pub cwd: String,
    pub prompt: String,
    pub engine: String,
    pub temporary: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<PermissionMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SettingChange {
    pub setting: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentUpdate {
    pub id: String,
    pub agent: String,
    #[serde(rename = "self")]
    pub own: bool,
    pub changes: Vec<SettingChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep: Option<bool>,
}

fn text(input: &Value, key: &str) -> Option<String> {
    input[key].as_str().filter(|s| !js_trim(s).is_empty()).map(str::to_owned)
}

fn mode(value: &Value) -> Option<PermissionMode> {
    serde_json::from_value(value.clone()).ok().filter(|m| *m != PermissionMode::Unknown)
}

fn unsupervised(mode: Option<PermissionMode>) -> bool {
    matches!(mode, Some(PermissionMode::BypassPermissions | PermissionMode::DontAsk))
}

impl AgentCreate {
    pub fn read(input: &Value) -> Self {
        Self {
            name: text(input, "name").unwrap_or_default(),
            cwd: text(input, "cwd").unwrap_or_default(),
            prompt: input["prompt"].as_str().unwrap_or_default().into(),
            engine: text(input, "engine").unwrap_or_default(),
            temporary: input["temporary"] == true,
            profile: text(input, "profile"),
            model: text(input, "model"),
            reasoning_effort: text(input, "reasoningEffort"),
            permission_mode: mode(&input["permissionMode"]),
        }
    }
    pub fn title(&self) -> String {
        let name = if self.name.is_empty() { "an agent" } else { &self.name };
        if self.temporary { format!("Create temporary agent {name}?") } else { format!("Create agent {name}?") }
    }
    pub fn runtime(&self) -> String {
        let mut parts = vec![self.profile.as_ref().map_or_else(|| "default profile".into(), |p| format!("profile {p}"))];
        parts.extend(
            [Some(&self.engine), self.model.as_ref(), self.reasoning_effort.as_ref()]
                .into_iter()
                .flatten()
                .filter(|s| !s.is_empty())
                .cloned(),
        );
        parts.join(" · ")
    }
    pub fn lines(&self) -> Vec<String> {
        self.prompt.trim_end_matches(is_js_space).split('\n').map(str::to_owned).collect()
    }
    pub fn unsupervised(&self) -> bool {
        unsupervised(self.permission_mode)
    }
}

fn labels(key: &str) -> Option<(&'static str, &'static str)> {
    Some(match key {
        "cwd" => ("folder", "default"),
        "profile" => ("profile", "default profile"),
        "model" => ("model", "profile default"),
        "reasoningEffort" => ("effort", "default"),
        "permissionMode" => ("permissions", "default"),
        _ => return None,
    })
}

impl SettingChange {
    fn read(input: &Value) -> Option<Self> {
        let setting = input["setting"].as_str()?;
        labels(setting)?;
        Some(Self { setting: setting.into(), before: text(input, "before"), after: text(input, "after") })
    }
    pub fn label(&self) -> &'static str {
        labels(&self.setting).unwrap_or_default().0
    }
    pub fn value(&self, value: Option<&str>) -> String {
        value.unwrap_or_else(|| labels(&self.setting).unwrap_or_default().1).into()
    }
    pub fn shown(&self, value: Option<&str>) -> String {
        if self.setting == "permissionMode"
            && let Some(value) = value
            && let Some(mode) = mode(&Value::String(value.into()))
        {
            return mode_label(mode).into();
        }
        self.value(value)
    }
    pub fn unsupervised(&self) -> bool {
        self.setting == "permissionMode" && self.after.as_deref().is_some_and(|s| matches!(s, "bypassPermissions" | "dontAsk"))
    }
}

impl AgentUpdate {
    pub fn read(input: &Value) -> Self {
        Self {
            id: text(input, "id").unwrap_or_default(),
            agent: text(input, "agent").unwrap_or_default(),
            own: input["self"] == true,
            changes: input["changes"].as_array().into_iter().flatten().filter_map(SettingChange::read).collect(),
            name: text(input, "name"),
            avatar: input["avatar"].is_object().then(|| input["avatar"].clone()),
            keep: (input["keep"] == true).then_some(true),
        }
    }
    pub fn title(&self) -> String {
        let name = if self.agent.is_empty() { "an agent" } else { &self.agent };
        let own = if self.own { "own " } else { "" };
        format!("Change {name}'s {own}settings?")
    }
    pub fn also(&self) -> Vec<String> {
        let mut lines = Vec::new();
        if let Some(name) = &self.name {
            lines.push(format!("renames it to {name}"));
        }
        if self.avatar.is_some() {
            lines.push("changes its avatar".into());
        }
        if self.keep == Some(true) {
            lines.push("keeps it as a permanent member".into());
        }
        lines
    }
}
