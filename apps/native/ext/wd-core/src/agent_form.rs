// The project heading's New agent form: the core's `CreateForm` held per open form, its fields set one at a time from
// TSX, each answer the whole form again.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};

use nsh_core::prelude::*;
use wd_native::rest::calls::list_profiles;
use wdffi::CreateForm;

use crate::{
    gateways::records,
    pickers::{PickerRow, Pickers, mode_of},
    sessions::{answer, call, list, poll_once},
};

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct AgentForm {
    pub id: u32,
    pub name: String,
    pub prompt: String,
    pub profile: Option<String>,
    pub profiles: Vec<AgentProfile>,
    pub shows_profile_picker: bool,
    /// Model, effort and mode, as the session's picker sheet draws them.
    pub pickers: Pickers,
    pub can_submit: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct AgentProfile {
    pub name: String,
    pub engine: String,
    pub unavailable: bool,
}

fn forms() -> &'static Mutex<HashMap<u32, (String, Arc<CreateForm>)>> {
    static FORMS: OnceLock<Mutex<HashMap<u32, (String, Arc<CreateForm>)>>> = OnceLock::new();
    FORMS.get_or_init(Mutex::default)
}

fn form(id: u32) -> Result<(String, Arc<CreateForm>), String> {
    forms().lock().unwrap_or_else(|p| p.into_inner()).get(&id).cloned().ok_or_else(|| "That form is closed".to_owned())
}

// The core's create form keeps its efforts beside the model picker, which leaves the picker's own list empty.
fn efforts(options: &[String], current: &str) -> Vec<PickerRow> {
    if options.is_empty() {
        return Vec::new();
    }
    let default = PickerRow { value: None, title: "Default".to_owned(), summary: None, selected: current.is_empty(), is_default: true };
    let levels = options.iter().map(|effort| PickerRow {
        value: Some(effort.clone()),
        title: effort.chars().next().map(|c| c.to_uppercase().chain(effort.chars().skip(1)).collect()).unwrap_or_default(),
        summary: None,
        selected: effort == current,
        is_default: false,
    });
    std::iter::once(default).chain(levels).collect()
}

fn view(id: u32, form: &CreateForm) -> AgentForm {
    let fields = form.fields();
    let state = form.state();
    let mut pickers = crate::pickers::of(form.model_picker(), form.mode_picker(), Some(state.model_label), Some(state.mode_label));
    pickers.efforts = efforts(&state.effort_options, &fields.reasoning_effort);
    AgentForm {
        id,
        name: fields.agent_name,
        prompt: fields.prompt,
        profile: fields.profile,
        profiles: state.profiles.into_iter().map(|p| AgentProfile { name: p.name, engine: p.engine, unavailable: p.unavailable }).collect(),
        shows_profile_picker: state.shows_profile_picker,
        pickers,
        can_submit: state.can_submit,
    }
}

pub(crate) async fn open(host_id: String, cwd: String) -> Result<AgentForm, String> {
    let record = records().into_iter().find(|r| r.id == host_id).ok_or("That gateway is gone")?;
    let form = CreateForm::agent(cwd, list(), host_id.clone(), None);
    match answer(&record, list_profiles()).await {
        Ok((status, _, body)) if status < 300 && form.set_profiles(body.clone()) => {}
        _ => form.set_profiles_unavailable(),
    }
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    forms().lock().unwrap_or_else(|p| p.into_inner()).insert(id, (host_id, Arc::clone(&form)));
    Ok(view(id, &form))
}

// `field`: `name`, `prompt`, `profile`, `model`, `effort` (null for the default) or `mode` (a wire name).
pub(crate) fn set(id: u32, field: &str, value: Option<String>) -> Result<AgentForm, String> {
    let (_, form) = form(id)?;
    let mut fields = form.fields();
    match field {
        "name" => fields.agent_name = value.unwrap_or_default(),
        "prompt" => fields.prompt = value.unwrap_or_default(),
        "profile" => fields.profile = value,
        "model" => fields.model = value.unwrap_or_default(),
        "effort" => fields.reasoning_effort = value.unwrap_or_default(),
        "mode" => fields.permission_mode = value.as_deref().and_then(mode_of).ok_or("Unknown mode")?,
        _ => return Err(format!("Unknown field {field}")),
    }
    form.update(fields);
    Ok(view(id, &form))
}

pub(crate) fn close(id: u32) {
    forms().lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
}

pub(crate) async fn create(id: u32) -> Result<(), String> {
    let (host_id, form) = form(id)?;
    let record = records().into_iter().find(|r| r.id == host_id).ok_or("That gateway is gone")?;
    call(&record, form.call()).await?;
    close(id);
    poll_once().await;
    Ok(())
}
