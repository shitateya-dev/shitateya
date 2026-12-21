use std::collections::HashMap;
use std::sync::RwLock;

use crate::features::timeline::domain::TimelineSequence;

#[derive(Debug, Clone)]
pub(crate) enum UndoEntry {
    Project,
    Timeline {
        before: Box<TimelineSequence>,
        after: Box<TimelineSequence>,
    },
    ProjectAndTimeline {
        before: Box<TimelineSequence>,
        after: Box<TimelineSequence>,
    },
}

#[derive(Debug, Default)]
struct ProjectEditHistory {
    undo_stack: Vec<UndoEntry>,
    redo_stack: Vec<UndoEntry>,
}

/// Composition-root undo/redo coordinator bridging Photo (`ProjectHistory`)
/// and Timeline (`TimelineSequence`) edits into a single chronological stack.
#[derive(Debug, Default)]
pub(crate) struct ProjectEditHistoryStore {
    histories: RwLock<HashMap<String, ProjectEditHistory>>,
}

impl ProjectEditHistoryStore {
    pub(crate) fn reset(&self, project_id: &str) {
        if let Ok(mut guard) = self.histories.write() {
            guard.insert(project_id.to_string(), ProjectEditHistory::default());
        }
    }

    pub(crate) fn record_project_edit(&self, project_id: &str) {
        if let Ok(mut guard) = self.histories.write() {
            let entry = guard.entry(project_id.to_string()).or_default();
            entry.undo_stack.push(UndoEntry::Project);
            entry.redo_stack.clear();
        }
    }

    pub(crate) fn record_timeline_edit(
        &self,
        project_id: &str,
        before: TimelineSequence,
        after: TimelineSequence,
    ) {
        if let Ok(mut guard) = self.histories.write() {
            let entry = guard.entry(project_id.to_string()).or_default();
            entry.undo_stack.push(UndoEntry::Timeline {
                before: Box::new(before),
                after: Box::new(after),
            });
            entry.redo_stack.clear();
        }
    }

    pub(crate) fn record_project_and_timeline_edit(
        &self,
        project_id: &str,
        before: TimelineSequence,
        after: TimelineSequence,
    ) {
        if let Ok(mut guard) = self.histories.write() {
            let entry = guard.entry(project_id.to_string()).or_default();
            entry.undo_stack.push(UndoEntry::ProjectAndTimeline {
                before: Box::new(before),
                after: Box::new(after),
            });
            entry.redo_stack.clear();
        }
    }

    pub(crate) fn peek_undo(&self, project_id: &str) -> Option<UndoEntry> {
        self.histories
            .read()
            .ok()
            .and_then(|guard| guard.get(project_id)?.undo_stack.last().cloned())
    }

    pub(crate) fn commit_undo(&self, project_id: &str) {
        if let Ok(mut guard) = self.histories.write() {
            if let Some(history) = guard.get_mut(project_id) {
                if let Some(entry) = history.undo_stack.pop() {
                    history.redo_stack.push(entry);
                }
            }
        }
    }

    pub(crate) fn peek_redo(&self, project_id: &str) -> Option<UndoEntry> {
        self.histories
            .read()
            .ok()
            .and_then(|guard| guard.get(project_id)?.redo_stack.last().cloned())
    }

    pub(crate) fn commit_redo(&self, project_id: &str) {
        if let Ok(mut guard) = self.histories.write() {
            if let Some(history) = guard.get_mut(project_id) {
                if let Some(entry) = history.redo_stack.pop() {
                    history.undo_stack.push(entry);
                }
            }
        }
    }

    pub(crate) fn can_undo(&self, project_id: &str) -> bool {
        self.histories.read().ok().is_some_and(|guard| {
            guard
                .get(project_id)
                .is_some_and(|h| !h.undo_stack.is_empty())
        })
    }

    pub(crate) fn can_redo(&self, project_id: &str) -> bool {
        self.histories.read().ok().is_some_and(|guard| {
            guard
                .get(project_id)
                .is_some_and(|h| !h.redo_stack.is_empty())
        })
    }
}
