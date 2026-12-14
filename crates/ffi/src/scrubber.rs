// The overview rail as records: clusters for a Canvas to paint, a peek for the one under the finger, and the band
// and scrub arithmetic so the app never re-derives the scale. `lane` and `kind` are the web's names (`l`, `turnFailed`).
use wd_native::scrubber::{self, Cluster, Lane, Mark, MarkKind, Member, Peek};
use wd_native::snapshot;

pub struct Rail {
    height: f64,
    clusters: Vec<Cluster>,
}

impl Rail {
    pub fn snapshot(&self) -> Vec<u8> {
        snapshot::scrubber(self.height, &self.clusters)
    }

    pub fn hit(&self, session: &crate::Session, token: u64, x: f64, y: f64, width: f64, slop: f64) -> Vec<u8> {
        let hit = scrubber::cluster_at(&self.clusters, x, y, width, slop).and_then(|index| {
            let cluster = &self.clusters[index];
            let y = y.clamp(cluster.y, cluster.y + cluster.h);
            let row = cluster.nearest_member(y).map(|mark| mark.row_index);
            let peek = session.live().scrubber_peek(None, cluster, y)?;
            Some((row, peek))
        });
        snapshot::scrubber_hit(token, hit)
    }
}

impl crate::Session {
    pub fn rail(&self, bookmarks: &[String], height: f64, viewport: f64, bottom_aligned: bool) -> Rail {
        let live = self.live();
        let clusters = live.view().scrubber(live.state().pending_approvals.len(), bookmarks, height, viewport, bottom_aligned);
        Rail { height, clusters }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ScrubMark {
    pub kind: String,
    pub hue: Option<u16>,
    pub item_index: Option<u32>,
    pub row_index: u32,
    pub turn_index: Option<u32>,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ScrubCluster {
    pub lane: String,
    pub kind: String,
    pub hue: Option<u16>,
    pub y: f64,
    pub h: f64,
    pub marks: Vec<ScrubMark>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ScrubPeekLine {
    pub glyph: Option<String>,
    pub text: String,
    pub tone: String,
    pub excerpt: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ScrubPeek {
    pub title: String,
    pub lines: Vec<ScrubPeekLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct ScrubBand {
    pub top: f64,
    pub h: f64,
}

const KINDS: [MarkKind; 10] = [
    MarkKind::User,
    MarkKind::Subagent,
    MarkKind::Shell,
    MarkKind::Turn,
    MarkKind::TurnFailed,
    MarkKind::ToolFailed,
    MarkKind::Error,
    MarkKind::Approval,
    MarkKind::Recap,
    MarkKind::Bookmark,
];

fn kind_of(raw: &str) -> MarkKind {
    KINDS.into_iter().find(|kind| kind.raw() == raw).unwrap_or(MarkKind::Turn)
}

fn lane_of(raw: &str) -> Lane {
    [Lane::Left, Lane::Right, Lane::Full].into_iter().find(|lane| lane.raw() == raw).unwrap_or(Lane::Full)
}

impl From<&Cluster> for ScrubCluster {
    fn from(cluster: &Cluster) -> Self {
        ScrubCluster {
            hue: cluster.hue,
            lane: cluster.lane.raw().to_owned(),
            kind: cluster.kind.raw().to_owned(),
            y: cluster.y,
            h: cluster.h,
            marks: cluster
                .marks
                .iter()
                .map(|member| ScrubMark {
                    hue: member.mark.hue,
                    kind: member.mark.kind.raw().to_owned(),
                    item_index: member.mark.item_index.map(|i| i as u32),
                    row_index: member.mark.row_index as u32,
                    turn_index: member.mark.turn_index.map(|i| i as u32),
                    y: member.y,
                })
                .collect(),
        }
    }
}

impl From<&ScrubCluster> for Cluster {
    fn from(cluster: &ScrubCluster) -> Self {
        Cluster {
            hue: cluster.hue,
            lane: lane_of(&cluster.lane),
            kind: kind_of(&cluster.kind),
            y: cluster.y,
            h: cluster.h,
            marks: cluster
                .marks
                .iter()
                .map(|mark| Member {
                    mark: Mark {
                        hue: mark.hue,
                        kind: kind_of(&mark.kind),
                        item_index: mark.item_index.map(|i| i as usize),
                        row_index: mark.row_index as usize,
                        turn_index: mark.turn_index.map(|i| i as usize),
                    },
                    y: mark.y,
                })
                .collect(),
        }
    }
}

impl From<Peek> for ScrubPeek {
    fn from(peek: Peek) -> Self {
        ScrubPeek {
            title: peek.title,
            lines: peek
                .lines
                .into_iter()
                .map(|line| ScrubPeekLine {
                    glyph: line.glyph.map(str::to_owned),
                    text: line.text,
                    tone: line.tone.raw().to_owned(),
                    excerpt: line.excerpt,
                })
                .collect(),
        }
    }
}

// The row a tap on `cluster` at rail `y` lands on; `None` for the approval pin, which means "go to the bottom".
#[uniffi::export]
pub fn scrub_target(cluster: ScrubCluster, y: f64) -> Option<u32> {
    Cluster::from(&cluster).nearest_member(y).map(|mark| mark.row_index as u32)
}

#[uniffi::export]
pub fn scrub_band(rail_h: f64, total: f64, viewport_h: f64, scroll_offset: f64) -> ScrubBand {
    let band = scrubber::band(rail_h, total, viewport_h, scroll_offset);
    ScrubBand { top: band.top, h: band.h }
}

// The scroll offset (top of the viewport, from the transcript's top) a drag at `fraction` of the rail asks for.
#[uniffi::export]
pub fn scrub_offset(fraction: f64, total: f64, viewport_h: f64) -> f64 {
    scrubber::scrub_offset(fraction, total, viewport_h)
}

// Which of `clusters` a finger at rail-local `x`, `y` presses (see the core's `cluster_at`).
#[uniffi::export]
pub fn scrub_hit(clusters: Vec<ScrubCluster>, x: f64, y: f64, rail_w: f64, slop: f64) -> Option<u32> {
    let clusters: Vec<Cluster> = clusters.iter().map(Cluster::from).collect();
    scrubber::cluster_at(&clusters, x, y, rail_w, slop).map(|index| index as u32)
}

// How far a bottom-anchored transcript shorter than its viewport pushes its rail down.
#[uniffi::export]
pub fn scrub_pad(rail_h: f64, total: f64, viewport_h: f64) -> f64 {
    scrubber::anchor_pad(rail_h, total, viewport_h)
}

#[cfg(test)]
mod tests {
    use crate::{Metrics, Session};
    use wd_native::snapshot::VERSION;

    #[test]
    fn rail_snapshot_and_hits_share_the_same_placement() {
        let metrics = Metrics { cell: 8.0, line: 16.0, width: 400.0, font_size: 13.0 };
        let session = Session::new(0, true, "rail".into(), metrics, None, None);
        session.set_speaker_lane(Some(vec![]));
        session.opened();
        session.received_batch(
            [
                r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"session":{"id":"s1","status":"idle","cwd":"/r","createdAt":1,"lastSeq":1,"epoch":1,"pendingPermissionCount":0}}"#,
                r#"{"type":"event","event":{"seq":1,"ts":1,"type":"user_message","message":{"role":"user","content":"hello"},"parentToolUseId":null,"uuid":"m1"}}"#,
            ].join("\n"), 0.0,
        );
        let rail = session.rail(&[], 500.0, 500.0, false);
        let bytes = rail.snapshot();
        assert_eq!(bytes[0], VERSION);
        assert_eq!(bytes.len(), 9 + 13);
        assert_eq!(&bytes[5..10], &[1, 0, 0, 0, 0]);
        assert_eq!(bytes[11], 1);
        assert!(u16::from_le_bytes([bytes[12], bytes[13]]) < 360);
        let hit = rail.hit(&session, 123, 2.0, 1.0, 12.0, 8.0);
        assert_eq!(&hit[1..9], &123_u64.to_le_bytes());
        assert_eq!(&hit[9..13], &0_i32.to_le_bytes());
        assert!(hit.ends_with(b"hello"));
        let miss = rail.hit(&session, 124, 2.0, 490.0, 12.0, 8.0);
        assert_eq!(&miss[9..], &(-2_i32).to_le_bytes());

        session.received_batch(
            r#"{"type":"event","event":{"seq":2,"ts":2,"type":"permission_requested","request":{"id":"p","toolName":"Bash","input":{"command":"ls"},"toolUseId":"ls"}}}"#.into(),
            1.0,
        );
        let bottom = session.rail(&[], 500.0, 500.0, true);
        let pad = 500.0 - session.live().view().book().total_height();
        assert!(pad > 0.0);
        assert_eq!(bottom.clusters[0].y, pad);
        assert_eq!(bottom.clusters.last().unwrap().y, 498.0);
        let touch = |y| bottom.hit(&session, 125, 2.0, y, 12.0, 8.0);
        assert_eq!(&touch(1.0)[9..], &(-2_i32).to_le_bytes());
        assert_eq!(&touch(pad + 1.0)[9..13], &0_i32.to_le_bytes());
        assert_eq!(&touch(499.0)[9..13], &(-1_i32).to_le_bytes());
    }
}
