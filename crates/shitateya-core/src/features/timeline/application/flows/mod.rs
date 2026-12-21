use crate::features::timeline::application::ports::{TimelineRepositoryPort, VideoExporterPort};
use crate::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TimelineError, TimelineSequence, TimelineTrack, TrackKind, TransitionSpec, VideoExportOutcome,
    VideoExportSpec,
};

pub struct TimelineFlows<'a> {
    repository: &'a dyn TimelineRepositoryPort,
    exporter: &'a dyn VideoExporterPort,
}

impl<'a> TimelineFlows<'a> {
    pub fn new(
        repository: &'a dyn TimelineRepositoryPort,
        exporter: &'a dyn VideoExporterPort,
    ) -> Self {
        Self {
            repository,
            exporter,
        }
    }

    pub fn initialize_timeline(
        &self,
        project_id: String,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        let sequence = TimelineSequence::default_studio_layout(project_id, width, height, fps);
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn get_timeline(&self, project_id: &str) -> Result<TimelineSequence, TimelineError> {
        self.repository.load(project_id)
    }

    pub fn add_track(
        &self,
        project_id: &str,
        id: String,
        name: String,
        kind: TrackKind,
    ) -> Result<TimelineSequence, TimelineError> {
        if name.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Track name must not be empty".to_string(),
            ));
        }
        let mut sequence = self.repository.load(project_id)?;
        sequence.tracks.push(TimelineTrack {
            id,
            name: name.trim().to_string(),
            kind,
            muted: false,
            solo: false,
            volume_db: 0.0,
            clips: Vec::new(),
            lyrics_cues: Vec::new(),
        });
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn add_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
    ) -> Result<TimelineSequence, TimelineError> {
        clip.validate()?;
        let mut sequence = self.repository.load(project_id)?;
        let track = sequence
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        track.clips.push(clip);
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn update_clip_transform(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transform: ClipTransform,
    ) -> Result<TimelineSequence, TimelineError> {
        transform.validate()?;
        let mut sequence = self.repository.load(project_id)?;
        let clip = find_clip_mut(&mut sequence, track_id, clip_id)?;
        clip.transform = transform;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn update_clip_adjustment(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        adjustment: ClipColorAdjustment,
    ) -> Result<TimelineSequence, TimelineError> {
        adjustment.validate()?;
        let mut sequence = self.repository.load(project_id)?;
        let clip = find_clip_mut(&mut sequence, track_id, clip_id)?;
        clip.adjustment = adjustment;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn set_transition(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transition: Option<TransitionSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        if let Some(ref tr) = transition {
            tr.validate()?;
        }
        let mut sequence = self.repository.load(project_id)?;
        let clip = find_clip_mut(&mut sequence, track_id, clip_id)?;
        clip.transition_in = transition;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn upsert_ducking_rule(
        &self,
        project_id: &str,
        rule: DuckingRule,
    ) -> Result<TimelineSequence, TimelineError> {
        rule.validate()?;
        let mut sequence = self.repository.load(project_id)?;
        let has_trigger = sequence
            .tracks
            .iter()
            .any(|t| t.id == rule.trigger_track_id);
        let has_target = sequence.tracks.iter().any(|t| t.id == rule.target_track_id);
        if !has_trigger {
            return Err(TimelineError::TrackNotFound(rule.trigger_track_id));
        }
        if !has_target {
            return Err(TimelineError::TrackNotFound(rule.target_track_id));
        }
        if let Some(existing) = sequence.ducking_rules.iter_mut().find(|r| r.id == rule.id) {
            *existing = rule;
        } else {
            sequence.ducking_rules.push(rule);
        }
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn set_audio_mix_preset(
        &self,
        project_id: &str,
        preset: AudioMixPreset,
    ) -> Result<TimelineSequence, TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        sequence.active_mix_preset = preset;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn upsert_lyrics_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue: LyricsCue,
    ) -> Result<TimelineSequence, TimelineError> {
        cue.validate()?;
        let mut sequence = self.repository.load(project_id)?;
        let track = sequence
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if track.kind != TrackKind::Lyrics {
            return Err(TimelineError::InvalidSpec(format!(
                "Track {track_id} is not a lyrics track"
            )));
        }
        if let Some(existing) = track.lyrics_cues.iter_mut().find(|c| c.id == cue.id) {
            *existing = cue;
        } else {
            track.lyrics_cues.push(cue);
        }
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn export_video(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, TimelineError> {
        spec.validate()?;
        let sequence = self.repository.load(project_id)?;
        self.exporter.export_video(&sequence, spec)
    }
}

fn find_clip_mut<'a>(
    sequence: &'a mut TimelineSequence,
    track_id: &str,
    clip_id: &str,
) -> Result<&'a mut TimelineClip, TimelineError> {
    let track = sequence
        .tracks
        .iter_mut()
        .find(|t| t.id == track_id)
        .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
    track
        .clips
        .iter_mut()
        .find(|c| c.id == clip_id)
        .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))
}
