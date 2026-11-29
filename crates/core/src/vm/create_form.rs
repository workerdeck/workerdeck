use crate::rest::calls::{self, HttpCall, NewAgent};
use crate::rest::{AgentConfig, EngineCapabilities, ModelOption, PermissionMode, ProfileEngine, ProfileInfo, Sharing};
use crate::vm::model_menu::model_matches;
use crate::vm::pickers::{ModePicker, ModelPicker, PickerRow, mode_label, mode_rows};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeedLead {
    pub agent_id: String,
    pub name: String,
    pub owner: Option<String>,
}

// What the gateway says about a new agent under the chosen profile: the leads it could join, whether it may be
// shared and what it gets by default, and the owner it will carry.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentSeed {
    pub leads: Vec<SeedLead>,
    pub allow_shared: bool,
    pub shared: bool,
    pub owner: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fields {
    pub cwd: String,
    pub profile: Option<String>,
    pub permission_mode: PermissionMode,
    pub model: String,
    pub prompt: String,
    pub reasoning_effort: String,
    pub agent_name: String,
    pub brief: String,
    pub lead: Option<String>,
    pub sharing: Option<Sharing>,
}

impl Fields {
    fn new(cwd: String, lead: Option<String>) -> Self {
        Self {
            cwd,
            profile: None,
            permission_mode: PermissionMode::Default,
            model: String::new(),
            prompt: String::new(),
            reasoning_effort: String::new(),
            agent_name: String::new(),
            brief: String::new(),
            lead,
            sharing: None,
        }
    }
}

// The create agent form: profile -> engine -> capability record -> legal modes, models and efforts.
#[derive(Debug, Clone, PartialEq)]
pub struct CreateForm {
    fields: Fields,
    agent: AgentSeed,
    profiles: Vec<ProfileInfo>,
    profiles_unavailable: bool,
}

fn trimmed(text: &str) -> &str {
    text.trim()
}

fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

impl CreateForm {
    pub fn new(cwd: String, agent: AgentSeed, lead: Option<String>) -> Self {
        Self { fields: Fields::new(cwd, lead), agent, profiles: Vec::new(), profiles_unavailable: false }
    }

    pub fn fields(&self) -> &Fields {
        &self.fields
    }

    pub fn agent(&self) -> &AgentSeed {
        &self.agent
    }

    // A profile change adopts the new profile's defaults, its model too while the old profile's was untouched; every
    // other edit is taken as typed.
    pub fn update(&mut self, fields: Fields, reseed: impl FnOnce(Option<&str>) -> Option<AgentSeed>) {
        let profile_changed = fields.profile != self.fields.profile;
        let untouched = self.default_model().is_some_and(|model| model == fields.model);
        self.fields = fields;
        if profile_changed {
            if untouched {
                self.fields.model.clear();
            }
            self.apply_profile_defaults(reseed);
        }
    }

    pub fn profiles(&self) -> &[ProfileInfo] {
        &self.profiles
    }

    pub fn needs_profiles(&self) -> bool {
        self.profiles.is_empty() && !self.profiles_unavailable
    }

    // The body of `GET /profiles`. False when it is not a profiles answer.
    pub fn set_profiles(&mut self, body: &str, reseed: impl FnOnce(Option<&str>) -> Option<AgentSeed>) -> bool {
        let Ok(answer) = serde_json::from_str::<Value>(body) else { return false };
        let Some(rows) = answer.get("profiles").and_then(Value::as_array) else { return false };
        self.profiles = rows.iter().filter_map(|row| serde_json::from_value(row.clone()).ok()).collect();
        if self.fields.profile.is_none() {
            self.fields.profile = self.profiles.first().map(|p| p.name.clone());
        }
        self.apply_profile_defaults(reseed);
        true
    }

    // A gateway predating profiles answers 404: not an error, the form just never names one.
    pub fn set_profiles_unavailable(&mut self) {
        self.profiles_unavailable = true;
    }

    pub fn selected_profile(&self) -> Option<&ProfileInfo> {
        let name = self.fields.profile.as_deref()?;
        self.profiles.iter().find(|p| p.name == name)
    }

    pub fn engine(&self) -> ProfileEngine {
        self.selected_profile().map_or(ProfileEngine::Claude, ProfileInfo::resolved_engine)
    }

    pub fn capabilities(&self) -> EngineCapabilities {
        self.selected_profile().map_or_else(|| self.engine().capabilities(), ProfileInfo::resolved_capabilities)
    }

    pub fn available_modes(&self) -> Vec<PermissionMode> {
        self.capabilities().permission_modes.into_iter().filter(|m| *m != PermissionMode::Unknown).collect()
    }

    // A provider profile's declared ids; empty means the model is typed.
    pub fn model_options(&self) -> Vec<String> {
        self.selected_profile().and_then(|p| p.provider.as_ref()?.models.clone()).unwrap_or_default()
    }

    pub fn catalog(&self) -> &[ModelOption] {
        self.selected_profile().and_then(|p| p.models.as_deref()).unwrap_or_default()
    }

    pub fn default_model(&self) -> Option<&str> {
        self.selected_profile()?.default_model.as_deref()
    }

    fn catalog_row(&self, model: &str) -> Option<&ModelOption> {
        let model = trimmed(model);
        if model.is_empty() {
            return None;
        }
        self.catalog().iter().find(|row| model_matches(row, model))
    }

    // The chosen catalog row's efforts when it declares them, else the record's; empty hides the control.
    pub fn effort_options(&self) -> Vec<String> {
        if let Some(efforts) = self.catalog_row(&self.fields.model).and_then(|row| row.reasoning_efforts.clone()) {
            return efforts;
        }
        self.capabilities().reasoning_efforts.unwrap_or_default()
    }

    pub fn model_label(&self) -> String {
        let model = trimmed(&self.fields.model);
        self.catalog_row(model).map_or_else(|| model.to_owned(), |row| row.display_name.clone())
    }

    pub fn mode_label(&self) -> &'static str {
        mode_label(self.fields.permission_mode)
    }

    pub fn shows_profile_picker(&self) -> bool {
        self.profiles.len() > 1
    }

    fn host_cwd(&self) -> bool {
        self.capabilities().host_cwd != Some(false)
    }

    pub fn can_submit(&self) -> bool {
        !self.fields.agent_name.trim().is_empty() && (!self.host_cwd() || !self.fields.cwd.trim().is_empty())
    }

    pub fn sharing(&self) -> Sharing {
        self.fields.sharing.unwrap_or(if self.agent.shared { Sharing::Shared } else { Sharing::Private })
    }

    pub fn shows_sharing(&self) -> bool {
        self.agent.allow_shared && self.fields.lead.is_none()
    }

    // The profile's declared defaults, then every sticky choice snapped back into what this engine accepts: a mode,
    // model or effort from another profile must not survive into a request this one would refuse.
    fn apply_profile_defaults(&mut self, reseed: impl FnOnce(Option<&str>) -> Option<AgentSeed>) {
        if let Some(seed) = reseed(self.fields.profile.as_deref()) {
            self.agent = seed;
        }
        let Some(profile) = self.selected_profile().cloned() else { return };
        let caps = profile.resolved_capabilities();
        let defaults = profile.defaults.as_ref();
        if self.fields.model.trim().is_empty()
            && let Some(model) = profile.default_model.clone()
        {
            self.fields.model = model;
        }
        match defaults.and_then(|d| d.permission_mode).filter(|mode| caps.permission_modes.contains(mode)) {
            Some(mode) => self.fields.permission_mode = mode,
            None if !caps.permission_modes.contains(&self.fields.permission_mode) => {
                self.fields.permission_mode = caps.default_permission_mode
            }
            None => {}
        }
        let options = self.model_options();
        if !options.is_empty() {
            if !options.contains(&self.fields.model) {
                self.fields.model = profile.provider.as_ref().and_then(|p| p.model.clone()).unwrap_or_else(|| options[0].clone());
            }
        } else if !self.catalog().is_empty() && self.catalog_row(&self.fields.model).is_none() {
            let snapped = profile
                .default_model
                .filter(|model| self.catalog_row(model).is_some())
                .or_else(|| self.catalog().first().map(|row| row.value.clone()));
            self.fields.model = snapped.unwrap_or_default();
        }
        if !self.fields.reasoning_effort.is_empty() && !self.effort_options().contains(&self.fields.reasoning_effort) {
            self.fields.reasoning_effort.clear();
        }
    }

    pub fn model_picker(&self) -> ModelPicker {
        let current = non_empty(&self.fields.model);
        let default_model = self.default_model();
        let row = |option: &ModelOption| PickerRow {
            value: Some(option.value.clone()),
            title: option.display_name.clone(),
            summary: option.description.clone(),
            selected: current.as_deref().is_some_and(|id| model_matches(option, id)),
            is_default: default_model.is_some_and(|id| model_matches(option, id)),
        };
        let catalog = self.catalog();
        ModelPicker {
            title: "Select model".to_owned(),
            main: catalog.iter().filter(|o| o.primary.unwrap_or(true)).map(row).collect(),
            more: catalog.iter().filter(|o| !o.primary.unwrap_or(true)).map(row).collect(),
            efforts: Vec::new(),
        }
    }

    // Creating an agent is exactly when bypass can be chosen, so it is never greyed here.
    pub fn mode_picker(&self) -> ModePicker {
        let default_mode = self.selected_profile().and_then(|p| p.defaults.as_ref()?.permission_mode).unwrap_or(PermissionMode::Default);
        mode_rows(&self.available_modes(), |mode| mode == self.fields.permission_mode, Some(default_mode), Some(true))
    }

    // A member follows its lead, so sharing goes only with an explicit choice and no team; joining a lead of another
    // owner says so, or the gateway refuses it.
    pub fn request(&self) -> NewAgent {
        let f = &self.fields;
        let seed = &self.agent;
        let lead = f.lead.as_ref().and_then(|id| seed.leads.iter().find(|l| l.agent_id == *id));
        let cross_owner = lead.is_some_and(|lead| lead.owner != seed.owner);
        let effort = &f.reasoning_effort;
        NewAgent {
            name: non_empty(&f.agent_name),
            config: Some(AgentConfig {
                cwd: self.host_cwd().then(|| f.cwd.trim().to_owned()),
                profile: if self.profiles_unavailable { None } else { f.profile.clone() },
                model: non_empty(&f.model).or_else(|| self.default_model().map(str::to_owned)),
                reasoning_effort: (!effort.is_empty() && self.effort_options().contains(effort)).then(|| effort.clone()),
                permission_mode: Some(f.permission_mode),
                brief: non_empty(&f.brief),
                ..Default::default()
            }),
            prompt: non_empty(&f.prompt),
            lead: f.lead.clone(),
            sharing: f.sharing.filter(|_| f.lead.is_none() && seed.allow_shared),
            cross_owner: cross_owner.then_some(true),
        }
    }

    pub fn call(&self) -> HttpCall {
        calls::create_agent(&self.request())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PROFILES: &str = r#"{"profiles":[
        {"name":"main","engine":"claude","defaults":{"permissionMode":"plan"},
         "models":[{"value":"opus","displayName":"Opus","resolvedModel":"claude-opus-5","reasoningEfforts":["low","high"]},
                   {"value":"sonnet","displayName":"Sonnet"},
                   {"value":"haiku","displayName":"Haiku","primary":false}],
         "defaultModel":"claude-opus-5"},
        {"name":"cx","engine":"codex","models":[{"value":"gpt-5","displayName":"GPT-5"}],"defaultModel":"gpt-5"},
        {"name":"local","engine":"provider","provider":{"id":"openai","model":"m2","models":["m1","m2"]}},
        {"name":"bare","engine":"provider","provider":{"id":"openai"}},
        {"name":"auto","engine":"claude","defaults":{"permissionMode":"auto"},"defaultModel":"sonnet"},
        {"name":"cxplan","engine":"codex","defaults":{"permissionMode":"plan"}}
    ]}"#;

    fn none(_: Option<&str>) -> Option<AgentSeed> {
        None
    }

    fn form() -> CreateForm {
        let mut form = CreateForm::new("  /repo  ".into(), AgentSeed::default(), None);
        assert!(form.set_profiles(PROFILES, none));
        form
    }

    fn pick(form: &mut CreateForm, profile: &str) {
        let mut fields = form.fields().clone();
        fields.profile = Some(profile.into());
        form.update(fields, none);
    }

    fn edit(form: &mut CreateForm, change: impl FnOnce(&mut Fields)) {
        let mut fields = form.fields().clone();
        change(&mut fields);
        form.update(fields, none);
    }

    fn body(call: HttpCall) -> Value {
        serde_json::from_str(call.body.as_deref().unwrap()).unwrap()
    }

    fn seed() -> AgentSeed {
        AgentSeed {
            leads: vec![
                SeedLead { agent_id: "a1".into(), name: "Lead".into(), owner: Some("tobias".into()) },
                SeedLead { agent_id: "a2".into(), name: "Other".into(), owner: Some("dan".into()) },
            ],
            allow_shared: true,
            shared: true,
            owner: Some("tobias".into()),
        }
    }

    #[test]
    fn the_static_records_follow_the_protocol_table() {
        let claude = ProfileEngine::Claude.capabilities();
        assert_eq!(claude.permission_modes.len(), 6);
        assert_eq!(claude.background_tasks, Some(true));
        let codex = ProfileEngine::Codex.capabilities();
        assert!(!codex.permission_modes.contains(&PermissionMode::Plan));
        assert_eq!((codex.fork_session, codex.background_tasks, codex.engine_sleep), (Some(false), None, Some(true)));
        let provider = ProfileEngine::Provider.capabilities();
        assert_eq!((provider.host_cwd, provider.engine_sleep, provider.reasoning_efforts), (Some(false), Some(false), None));
        assert_eq!(ProfileEngine::Unknown.capabilities(), claude);
    }

    #[test]
    fn the_first_profile_is_chosen_and_its_defaults_adopted() {
        let form = form();
        assert_eq!(form.fields().profile.as_deref(), Some("main"));
        assert_eq!(form.fields().permission_mode, PermissionMode::Plan);
        assert!(form.shows_profile_picker());
        assert_eq!(form.mode_label(), "Plan");
        assert!(!form.needs_profiles());
    }

    #[test]
    fn a_body_that_is_not_a_profiles_answer_is_refused() {
        let mut form = CreateForm::new(String::new(), AgentSeed::default(), None);
        assert!(!form.set_profiles("<html>", none));
        assert!(!form.set_profiles(r#"{"sessions":[]}"#, none));
        assert!(form.needs_profiles());
        form.set_profiles_unavailable();
        assert!(!form.needs_profiles());
        assert_eq!(form.engine(), ProfileEngine::Claude);
        assert_eq!(form.capabilities(), ProfileEngine::Claude.capabilities());
    }

    #[test]
    fn a_mode_the_new_engine_lacks_falls_back_to_its_default() {
        let mut form = form();
        pick(&mut form, "cx");
        assert_eq!(form.fields().permission_mode, PermissionMode::Default);
        assert_eq!(form.available_modes(), ProfileEngine::Codex.capabilities().permission_modes);
    }

    #[test]
    fn a_mode_the_new_engine_has_survives_the_switch() {
        let mut form = form();
        pick(&mut form, "cx");
        edit(&mut form, |f| f.permission_mode = PermissionMode::AcceptEdits);
        pick(&mut form, "local");
        assert_eq!(form.fields().permission_mode, PermissionMode::Default);
        edit(&mut form, |f| f.permission_mode = PermissionMode::DontAsk);
        pick(&mut form, "bare");
        assert_eq!(form.fields().permission_mode, PermissionMode::DontAsk);
    }

    #[test]
    fn a_profile_default_mode_wins_only_when_the_engine_offers_it() {
        let mut form = form();
        pick(&mut form, "auto");
        assert_eq!(form.fields().permission_mode, PermissionMode::Auto);
        assert_eq!(form.fields().model, "sonnet");
        pick(&mut form, "cxplan");
        assert_eq!(form.fields().permission_mode, PermissionMode::Auto);
        edit(&mut form, |f| f.permission_mode = PermissionMode::Plan);
        pick(&mut form, "cxplan");
        pick(&mut form, "main");
        pick(&mut form, "cxplan");
        assert_eq!(form.fields().permission_mode, PermissionMode::Default);
    }

    #[test]
    fn an_empty_model_takes_the_profile_default() {
        let mut form = CreateForm::new("/r".into(), AgentSeed::default(), None);
        let body = r#"{"profiles":[{"name":"auto","defaultModel":"sonnet","models":[{"value":"sonnet","displayName":"Sonnet"}]}]}"#;
        form.set_profiles(body, none);
        assert_eq!(form.fields().model, "sonnet");
        assert_eq!(form.model_label(), "Sonnet");
        assert!(!form.shows_profile_picker());
    }

    #[test]
    fn a_provider_model_snaps_into_its_declared_ids() {
        let mut form = form();
        pick(&mut form, "local");
        assert_eq!(form.model_options(), ["m1", "m2"]);
        assert_eq!(form.fields().model, "m2");
        edit(&mut form, |f| f.model = "m1".into());
        pick(&mut form, "bare");
        assert_eq!(form.fields().model, "m1");
        assert!(form.model_options().is_empty());
        pick(&mut form, "local");
        assert_eq!(form.fields().model, "m1");
    }

    #[test]
    fn a_provider_without_a_model_snaps_to_its_first_id() {
        let mut form = CreateForm::new("/r".into(), AgentSeed::default(), None);
        form.set_profiles(r#"{"profiles":[{"name":"p","engine":"provider","provider":{"id":"x","models":["a","b"]}}]}"#, none);
        assert_eq!(form.fields().model, "a");
    }

    #[test]
    fn a_catalog_model_the_next_catalog_lacks_snaps_to_its_default() {
        let mut form = form();
        edit(&mut form, |f| f.model = "opus".into());
        pick(&mut form, "cx");
        assert_eq!(form.fields().model, "gpt-5");
        edit(&mut form, |f| f.model = "custom".into());
        pick(&mut form, "main");
        assert_eq!(form.fields().model, "claude-opus-5");
    }

    #[test]
    fn the_default_model_follows_the_profile_until_one_is_picked() {
        let mut form = form();
        assert_eq!(form.fields().model, "claude-opus-5");
        pick(&mut form, "auto");
        assert_eq!(form.fields().model, "sonnet");
        pick(&mut form, "main");
        edit(&mut form, |f| f.model = "haiku".into());
        pick(&mut form, "auto");
        assert_eq!(form.fields().model, "haiku");
    }

    #[test]
    fn efforts_come_from_the_catalog_row_then_the_record() {
        let mut form = form();
        assert_eq!(form.effort_options(), ["low", "high"]);
        assert_eq!(form.model_label(), "Opus");
        edit(&mut form, |f| f.model = "custom-id".into());
        assert_eq!(form.model_label(), "custom-id");
        assert_eq!(form.effort_options(), ["low", "medium", "high", "xhigh", "max"]);
        edit(&mut form, |f| f.model = "claude-opus-5[1m]".into());
        assert_eq!(form.effort_options(), ["low", "high"]);
        pick(&mut form, "local");
        assert!(form.effort_options().is_empty());
    }

    #[test]
    fn an_effort_the_new_profile_lacks_is_cleared() {
        let mut form = form();
        edit(&mut form, |f| f.reasoning_effort = "max".into());
        pick(&mut form, "cx");
        assert_eq!(form.fields().reasoning_effort, "");
        edit(&mut form, |f| f.reasoning_effort = "high".into());
        pick(&mut form, "main");
        assert_eq!(form.fields().reasoning_effort, "high");
    }

    #[test]
    fn a_request_trims_and_omits() {
        let mut form = form();
        edit(&mut form, |f| {
            f.agent_name = " Ada ".into();
            f.prompt = "  hi  ".into();
            f.model = " opus ".into();
            f.reasoning_effort = "high".into();
        });
        assert_eq!(
            body(form.call()),
            json!({
                "name": "Ada",
                "config": { "cwd": "/repo", "profile": "main", "model": "opus", "reasoningEffort": "high", "permissionMode": "plan" },
                "prompt": "hi"
            })
        );
        edit(&mut form, |f| f.prompt = "   ".into());
        assert_eq!(body(form.call()).get("prompt"), None);
        pick(&mut form, "local");
        assert_eq!(body(form.call())["config"].get("cwd"), None);
        let mut old = CreateForm::new(String::new(), AgentSeed::default(), None);
        old.set_profiles_unavailable();
        assert_eq!(body(old.call())["config"].get("profile"), None);
    }

    #[test]
    fn a_name_is_required_and_a_cwd_only_on_a_host_engine() {
        let mut form = form();
        assert!(!form.can_submit());
        edit(&mut form, |f| f.agent_name = "  ".into());
        assert!(!form.can_submit());
        edit(&mut form, |f| f.agent_name = "Ada".into());
        assert!(form.can_submit());
        edit(&mut form, |f| f.cwd = " ".into());
        assert!(!form.can_submit());
        pick(&mut form, "local");
        assert!(form.can_submit());
    }

    #[test]
    fn the_pickers_show_the_catalog_and_the_engine_modes() {
        let mut form = form();
        edit(&mut form, |f| f.model = "sonnet".into());
        let models = form.model_picker();
        let titles = |rows: &[PickerRow]| rows.iter().map(|r| r.title.clone()).collect::<Vec<_>>();
        assert_eq!((titles(&models.main), titles(&models.more)), (vec!["Opus".to_owned(), "Sonnet".to_owned()], vec!["Haiku".to_owned()]));
        assert!(models.main[0].is_default && !models.main[0].selected);
        assert!(models.main[1].selected);
        assert!(models.efforts.is_empty());
        let modes = form.mode_picker();
        assert_eq!(modes.rows.last().map(|r| r.mode), Some(PermissionMode::BypassPermissions));
        assert!(modes.rows.iter().all(|r| !r.disabled));
        assert!(modes.rows.iter().all(|r| r.is_default == (r.mode == PermissionMode::Plan)));
        assert!(modes.rows.iter().any(|r| r.selected && r.mode == PermissionMode::Plan));
        pick(&mut form, "cx");
        assert_eq!(form.mode_picker().rows.len(), 4);
    }

    #[test]
    fn an_agent_request_carries_the_session_fields_as_config() {
        let mut form = CreateForm::new("/repo".into(), seed(), None);
        form.set_profiles(PROFILES, none);
        edit(&mut form, |f| {
            f.agent_name = "  Ada ".into();
            f.brief = " standing ".into();
            f.prompt = "go".into();
        });
        assert_eq!(form.sharing(), Sharing::Shared);
        assert_eq!(
            body(form.call()),
            json!({
                "name": "Ada",
                "config": { "cwd": "/repo", "profile": "main", "model": "claude-opus-5", "permissionMode": "plan", "brief": "standing" },
                "prompt": "go"
            })
        );
    }

    #[test]
    fn an_agent_shares_only_by_explicit_choice_outside_a_team() {
        let mut form = CreateForm::new("/repo".into(), seed(), None);
        edit(&mut form, |f| f.sharing = Some(Sharing::Private));
        assert_eq!(body(form.call())["sharing"], json!("private"));
        assert!(form.shows_sharing());
        edit(&mut form, |f| f.lead = Some("a1".into()));
        assert!(!form.shows_sharing());
        let sent = body(form.call());
        assert_eq!((sent.get("sharing"), sent["lead"].clone(), sent.get("crossOwner")), (None, json!("a1"), None));
        let mut closed = CreateForm::new("/repo".into(), AgentSeed { allow_shared: false, ..seed() }, None);
        edit(&mut closed, |f| f.sharing = Some(Sharing::Shared));
        assert_eq!(body(closed.call()).get("sharing"), None);
    }

    #[test]
    fn joining_another_owners_lead_says_so() {
        let mut form = CreateForm::new("/repo".into(), seed(), Some("a2".into()));
        assert_eq!(form.fields().lead.as_deref(), Some("a2"));
        assert_eq!(body(form.call())["crossOwner"], json!(true));
        edit(&mut form, |f| f.lead = Some("gone".into()));
        assert_eq!(body(form.call()).get("crossOwner"), None);
    }

    #[test]
    fn a_profile_change_reseeds_the_agent() {
        let mut form = CreateForm::new("/repo".into(), seed(), None);
        form.set_profiles(PROFILES, |profile| {
            assert_eq!(profile, Some("main"));
            None
        });
        assert_eq!(form.agent(), &seed());
        let mut fields = form.fields().clone();
        fields.profile = Some("cx".into());
        form.update(fields, |profile| Some(AgentSeed { shared: false, owner: profile.map(str::to_owned), ..seed() }));
        assert_eq!(form.sharing(), Sharing::Private);
        assert_eq!(form.agent().owner.as_deref(), Some("cx"));
    }
}
