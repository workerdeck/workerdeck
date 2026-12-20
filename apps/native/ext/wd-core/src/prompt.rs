// The docked approval or question as TSX reads it: `wdffi::Prompt` reshaped into `JsObject`s, and the core's selection
// rules as synchronous calls so a tap never waits on the engine thread.

use nsh_core::prelude::*;
use wd_native::vm::prompt as core;
use wdffi::{ChoiceKey, PromptKind};

/// One button of an approval.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct PromptChoice {
    /// `allow`, `deny` or `stop`.
    pub key: String,
    pub label: String,
    pub danger: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Question {
    pub question: String,
    pub header: String,
    pub options: Vec<QuestionOption>,
    pub multi_select: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ParkedQuestion {
    pub id: String,
    pub updated_at: f64,
    pub context: Option<String>,
    pub items: Vec<Question>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ParkedAnswer {
    pub choices: Vec<String>,
    pub text: String,
    pub skipped: bool,
}

impl From<core::ParkedQuestion> for ParkedQuestion {
    fn from(pack: core::ParkedQuestion) -> Self {
        Self {
            id: pack.id,
            updated_at: pack.updated_at as f64,
            context: pack.context,
            items: pack.items.into_iter().map(|q| Question {
                question: q.question,
                header: q.header,
                multi_select: q.multi_select,
                options: q.options.into_iter().map(|o| QuestionOption {
                    label: o.label, description: o.description, preview: o.preview,
                }).collect(),
            }).collect(),
        }
    }
}

/// A shell_propose card: the command starts editable, a secret field shows when `secret`.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Proposal {
    pub command: String,
    pub secret: bool,
    pub no_input: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct AgentCreate {
    pub name: String,
    pub runtime: String,
    pub cwd: String,
    pub permissions: Option<String>,
    pub unsupervised: bool,
    pub temporary: bool,
    pub lines: Vec<String>,
    pub preview_lines: u32,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SettingChange {
    pub label: String,
    pub before: String,
    pub after: String,
    pub unsupervised: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct AgentUpdate {
    pub changes: Vec<SettingChange>,
    pub also: Vec<String>,
}

/// A plain permission's card title: `label(subject)` and what the call says it does.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct PromptCard {
    pub label: String,
    pub subject: String,
    pub description: Option<String>,
}

/// What the agent waits on.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Prompt {
    /// When the tool call asked (epoch ms), for "asked Ns ago".
    pub asked_at: Option<f64>,
    /// Set on a plain permission, which draws as the approval card.
    pub card: Option<PromptCard>,
    pub agent_create: Option<AgentCreate>,
    pub agent_update: Option<AgentUpdate>,
    pub request_id: String,
    pub kind: String,
    /// Prompts queued, this one included.
    pub waiting: u32,
    pub heading: String,
    pub subject: Option<String>,
    pub shell_lines: Vec<String>,
    /// A plan prompt's markdown, laid out as rows.
    pub plan_lines: Vec<String>,
    pub description: Option<String>,
    pub decision_reason: Option<String>,
    pub question: String,
    pub choices: Vec<PromptChoice>,
    pub deny_placeholder: String,
    pub questions: Vec<Question>,
    pub proposal: Option<Proposal>,
}

/// One question's answer while the reader picks.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Selection {
    pub labels: Vec<String>,
    pub other: String,
    pub other_active: bool,
}

impl From<Selection> for wdffi::Selection {
    fn from(s: Selection) -> Self {
        wdffi::Selection { labels: s.labels, other: s.other, other_active: s.other_active }
    }
}

impl From<Selection> for core::Selection {
    fn from(s: Selection) -> Self {
        core::Selection { labels: s.labels, other: s.other, other_active: s.other_active }
    }
}

impl From<core::Selection> for Selection {
    fn from(s: core::Selection) -> Self {
        Selection { labels: s.labels, other: s.other, other_active: s.other_active }
    }
}

pub(crate) fn prompt(p: wdffi::Prompt, plan_lines: Vec<String>, asked_at: Option<f64>) -> Prompt {
    Prompt {
        asked_at,
        card: p.card.map(|c| PromptCard { label: c.label, subject: c.subject, description: c.description }),
        request_id: p.request_id,
        agent_create: p.agent_create.map(|a| AgentCreate {
            name: a.name,
            runtime: a.runtime,
            cwd: a.cwd,
            permissions: a.permissions,
            unsupervised: a.unsupervised,
            temporary: a.temporary,
            lines: a.lines,
            preview_lines: a.preview_lines,
        }),
        agent_update: p.agent_update.map(|a| AgentUpdate {
            also: a.also,
            changes: a.changes.into_iter().map(|c| SettingChange {
                label: c.label, before: c.before, after: c.after, unsupervised: c.unsupervised,
            }).collect(),
        }),
        kind: match p.kind {
            PromptKind::AgentCreate => "agentCreate",
            PromptKind::AgentUpdate => "agentUpdate",
            PromptKind::Permission => "permission",
            PromptKind::Plan => "plan",
            PromptKind::Shell => "shell",
            PromptKind::Proposal => "proposal",
            PromptKind::Question => "question",
        }
        .into(),
        waiting: p.waiting,
        heading: p.heading,
        subject: p.subject,
        shell_lines: p.shell_lines,
        plan_lines,
        description: p.description,
        decision_reason: p.decision_reason,
        question: p.question,
        choices: p
            .choices
            .into_iter()
            .map(|c| PromptChoice {
                key: match c.key {
                    ChoiceKey::Allow => "allow",
                    ChoiceKey::Deny => "deny",
                    ChoiceKey::Stop => "stop",
                }
                .into(),
                label: c.option,
                danger: c.danger,
            })
            .collect(),
        deny_placeholder: p.deny_placeholder,
        questions: p
            .questions
            .into_iter()
            .map(|q| Question {
                question: q.question,
                header: q.header,
                multi_select: q.multi_select,
                options: q
                    .options
                    .into_iter()
                    .map(|o| QuestionOption { label: o.label, description: o.description, preview: o.preview })
                    .collect(),
            })
            .collect(),
        proposal: p.proposal.map(|p| Proposal { command: p.command, secret: p.secret, no_input: p.no_input }),
    }
}

/// The core's rules for picking answers, synchronous.
#[module]
pub struct Answers;

#[module]
impl Answers {
    /// Picks an option: replaces the pick of a single-select question, toggles it in a multi-select one.
    pub fn toggle(selection: Selection, label: String, multi_select: bool) -> Selection {
        core::toggle_label(&selection.into(), &label, multi_select).into()
    }

    /// Turns the typed answer on or off; on clears a single-select pick.
    pub fn toggle_other(selection: Selection, multi_select: bool) -> Selection {
        core::toggle_other(&selection.into(), multi_select).into()
    }

    /// The answer as it goes to the agent ("" when nothing is picked).
    pub fn text(selection: Selection) -> String {
        core::answer_for(&selection.into())
    }
}
