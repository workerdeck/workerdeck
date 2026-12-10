// The model, effort and mode pickers as TSX reads them: `wdffi`'s picker view models reshaped into `JsObject`s, modes
// by their wire names.

use nsh_core::prelude::*;
use wd_native::{
    rest::PermissionMode,
    vm::{pickers::mode_wire, session_chrome::mode_short_label},
};
use wdffi::Mode;

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct PickerRow {
    /// What `setModel` / `setEffort` takes; `null` picks the default.
    pub value: Option<String>,
    pub title: String,
    pub summary: Option<String>,
    pub selected: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ModeRow {
    /// The wire name `setMode` takes.
    pub mode: String,
    pub title: String,
    pub summary: String,
    pub selected: bool,
    pub is_default: bool,
    pub disabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Pickers {
    pub title: String,
    pub models: Vec<PickerRow>,
    pub more_models: Vec<PickerRow>,
    pub efforts: Vec<PickerRow>,
    pub modes: Vec<ModeRow>,
    /// The current model and mode, as the composer shows them.
    pub model_label: Option<String>,
    pub mode_label: Option<String>,
}

fn rows(rows: Vec<wdffi::PickerRow>) -> Vec<PickerRow> {
    rows.into_iter()
        .map(|row| PickerRow { value: row.value, title: row.title, summary: row.summary, selected: row.selected, is_default: row.is_default })
        .collect()
}

pub(crate) fn pickers(core: &wdffi::Session, model_label: Option<String>, mode_label: Option<String>) -> Pickers {
    of(core.model_picker(), core.mode_picker(), model_label, mode_label)
}

pub(crate) fn of(model: wdffi::ModelPicker, modes: wdffi::ModePicker, model_label: Option<String>, mode_label: Option<String>) -> Pickers {
    let modes: Vec<ModeRow> = modes
        .rows
        .into_iter()
        .map(|row| ModeRow {
            mode: mode_wire(PermissionMode::from(row.mode)).to_owned(),
            title: row.title,
            summary: row.summary,
            selected: row.selected,
            is_default: row.is_default,
            disabled: row.disabled,
        })
        .collect();
    Pickers {
        title: model.title,
        models: rows(model.main),
        more_models: rows(model.more),
        efforts: rows(model.efforts),
        model_label,
        // A session that has not reported its mode runs the picker's selected one.
        mode_label: mode_label
            .or_else(|| modes.iter().find(|row| row.selected).and_then(|row| mode_short_label(&row.mode)).map(str::to_owned)),
        modes,
    }
}

pub(crate) fn mode_of(wire: &str) -> Option<Mode> {
    Some(match wire {
        "default" => Mode::Default,
        "acceptEdits" => Mode::AcceptEdits,
        "bypassPermissions" => Mode::BypassPermissions,
        "plan" => Mode::Plan,
        "dontAsk" => Mode::DontAsk,
        "auto" => Mode::Auto,
        _ => return None,
    })
}
