#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineMark {
    Claude,
    Codex,
}

pub fn engine_mark(engine: &str) -> Option<EngineMark> {
    match engine {
        "claude" => Some(EngineMark::Claude),
        "codex" => Some(EngineMark::Codex),
        _ => None,
    }
}

impl EngineMark {
    // OpenAI's guidelines forbid colouring their mark's companion text, so only Claude's model name wears the vendor colour.
    pub fn tints_name(self) -> bool {
        self == EngineMark::Claude
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_engines_have_a_mark() {
        assert_eq!(engine_mark("claude"), Some(EngineMark::Claude));
        assert_eq!(engine_mark("codex"), Some(EngineMark::Codex));
        assert_eq!(engine_mark("ai-sdk"), None);
    }

    #[test]
    fn only_claude_tints_its_name() {
        assert!(EngineMark::Claude.tints_name());
        assert!(!EngineMark::Codex.tints_name());
    }
}
