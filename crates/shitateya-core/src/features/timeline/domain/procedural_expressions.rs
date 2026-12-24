//! Pure-domain sandboxed procedural expression evaluator and 3-band
//! audio-reactive envelope / beat onset extraction engine (Issue #1379).
//!
//! Zero external I/O and zero extra crate dependencies. Reuses existing
//! [`EasingKind`] and [`resolve_segment_easing`] from the timeline domain.
//!
//! Safety guarantees:
//! - Strict bounds on expression byte length, token count, AST node count,
//!   nesting depth (both parse-time and eval-time), frame count, keyframe count,
//!   and audio PCM sample count with `checked_mul` overflow checks before any
//!   allocation.
//! - Rejects division/modulo by zero, domain errors (`sqrt(<0)`, `log(<=0)`,
//!   invalid `pow`/`clamp`/`linear`/`ease`/`wiggle`/`loopOut`/`posterizeTime`/
//!   `smooth`), non-finite intermediate or final values, string literals outside
//!   `loopOut`, and malformed directives.
//! - Normalizes `-0.0` to `+0.0` on every output `f64` and guarantees complete
//!   bitwise determinism across repeated executions.

use std::f64::consts::{E, FRAC_1_SQRT_2, PI};

use serde::{Deserialize, Serialize};

use super::{resolve_segment_easing, EasingKind, KeyframeSpec, TimelineError};

/// Maximum expression string length in UTF-8 bytes.
pub const MAX_EXPRESSION_BYTES: usize = 4096;
/// Maximum number of lexical tokens produced from an expression.
pub const MAX_EXPRESSION_TOKENS: usize = 512;
/// Maximum number of AST nodes produced from an expression.
pub const MAX_EXPRESSION_NODES: usize = 256;
/// Maximum nesting depth permitted during parsing and AST evaluation.
pub const MAX_EXPRESSION_DEPTH: usize = 32;
/// Maximum number of frames evaluated in a single sequence call.
pub const MAX_EXPRESSION_FRAMES: usize = 36_000;
/// Maximum number of base keyframes supplied to expression evaluation.
pub const MAX_EXPRESSION_KEYFRAMES: usize = 4_096;
/// Minimum supported frame rate in frames per second.
pub const MIN_EXPRESSION_FPS: f64 = 1.0;
/// Maximum supported frame rate in frames per second.
pub const MAX_EXPRESSION_FPS: f64 = 240.0;
/// Minimum supported audio sample rate in Hz.
pub const MIN_AUDIO_SAMPLE_RATE: u32 = 8_000;
/// Maximum supported audio sample rate in Hz.
pub const MAX_AUDIO_SAMPLE_RATE: u32 = 192_000;
/// Maximum interleaved PCM `f32` samples accepted (approx. 128 MiB).
pub const MAX_AUDIO_SAMPLES: usize = 32_000_000;
/// Minimum envelope attack time constant in milliseconds.
pub const MIN_ATTACK_MS: f64 = 0.5;
/// Maximum envelope attack time constant in milliseconds.
pub const MAX_ATTACK_MS: f64 = 500.0;
/// Minimum envelope release time constant in milliseconds.
pub const MIN_RELEASE_MS: f64 = 1.0;
/// Maximum envelope release time constant in milliseconds.
pub const MAX_RELEASE_MS: f64 = 2_000.0;
/// Default envelope attack time constant in milliseconds.
pub const DEFAULT_ATTACK_MS: f64 = 8.0;
/// Default envelope release time constant in milliseconds.
pub const DEFAULT_RELEASE_MS: f64 = 80.0;
/// Maximum fBm octaves allowed in `wiggle`.
pub const MAX_WIGGLE_OCTAVES: u32 = 8;
/// Maximum exact-integer absolute seed allowed in `wiggle` (`2^53`).
pub const MAX_WIGGLE_SEED_ABS: f64 = 9_007_199_254_740_992.0;
/// Maximum sample count allowed in `smooth`.
pub const MAX_SMOOTH_SAMPLES: u32 = 65;
/// Maximum target frame rate allowed in `posterizeTime`.
pub const MAX_POSTERIZE_FPS: f64 = 1_000.0;
/// Crossover frequency separating Bass and Mid bands (Hz).
pub const AUDIO_LOW_CROSSOVER_HZ: f64 = 250.0;
/// Crossover frequency separating Mid and Treble bands (Hz).
pub const AUDIO_HIGH_CROSSOVER_HZ: f64 = 2_000.0;
/// RMS threshold at or below which audio is treated as digital silence.
pub const SILENCE_RMS_EPS: f64 = 1e-6;

const TIME_QUANT_EPS: f64 = 1e-9;

/// Keyframe extrapolation mode supported by `loopOut(mode)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopOutMode {
    Cycle,
    PingPong,
    Offset,
    Continue,
}

impl LoopOutMode {
    fn parse(raw: &str) -> Result<Self, TimelineError> {
        match raw {
            "cycle" => Ok(Self::Cycle),
            "pingpong" => Ok(Self::PingPong),
            "offset" => Ok(Self::Offset),
            "continue" => Ok(Self::Continue),
            other => Err(TimelineError::InvalidSpec(format!(
                "Unknown loopOut mode: '{other}' (expected cycle, pingpong, offset, or continue)"
            ))),
        }
    }
}

/// Keyframe entry used as the base curve for expression evaluation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ExpressionKeyframe {
    pub time_sec: f64,
    pub value: f64,
    #[serde(default)]
    pub easing: EasingKind,
}

impl ExpressionKeyframe {
    /// Converts a timeline [`KeyframeSpec`] (millisecond timestamp) into seconds.
    pub fn from_keyframe_spec(spec: &KeyframeSpec) -> Self {
        Self {
            time_sec: f64::from(spec.time_ms) / 1000.0,
            value: spec.value,
            easing: spec.easing,
        }
    }
}

/// Normalized audio-reactive envelope and beat onset values for a single frame.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct AudioReactiveFrame {
    pub level: f64,
    pub bass: f64,
    pub mid: f64,
    pub treble: f64,
    pub onset: f64,
}

/// Input PCM waveform specification for [`analyze_audio_reactive_envelopes`].
#[derive(Debug, Clone, Copy)]
pub struct AudioReactiveInput<'a> {
    pub samples: &'a [f32],
    pub channels: u16,
    pub sample_rate: u32,
    pub fps: f64,
    pub frame_count: usize,
    pub attack_ms: Option<f64>,
    pub release_ms: Option<f64>,
}

/// Input specification for batch frame evaluation via [`evaluate_expression_sequence`].
#[derive(Debug, Clone, Copy)]
pub struct ExpressionSequenceSpec<'a> {
    pub expression: &'a str,
    pub fps: f64,
    pub frame_count: usize,
    pub duration_sec: Option<f64>,
    pub keyframes: &'a [ExpressionKeyframe],
    pub audio: Option<&'a [AudioReactiveFrame]>,
}

/// Evaluated sequence output with summary statistics and AST metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExpressionSequenceResult {
    pub values: Vec<f64>,
    pub posterize_fps: Option<f64>,
    pub min_value: f64,
    pub max_value: f64,
    pub ast_node_count: usize,
    pub max_depth_used: usize,
}

/// Pre-compiled, validated sandbox expression AST.
#[derive(Debug, Clone)]
pub struct CompiledExpression {
    root: ExprNode,
    posterize_fps: Option<f64>,
    node_count: usize,
    max_depth: usize,
}

impl CompiledExpression {
    /// Returns the total AST node count (excluding any leading `posterizeTime` directive).
    pub fn node_count(&self) -> usize {
        self.node_count
    }

    /// Returns the maximum nesting depth recorded while compiling the expression.
    pub fn max_depth(&self) -> usize {
        self.max_depth
    }

    /// Returns the target frame rate from a leading `posterizeTime(fps);` directive, if any.
    pub fn posterize_fps(&self) -> Option<f64> {
        self.posterize_fps
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VarKind {
    Time,
    Frame,
    Fps,
    Duration,
    Value,
    Pi,
    E,
    AudioLevel,
    AudioBass,
    AudioMid,
    AudioTreble,
    AudioOnset,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnaryOp {
    Plus,
    Neg,
    Not,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
    And,
    Or,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MathFunc {
    Sin,
    Cos,
    Tan,
    Abs,
    Sqrt,
    Pow,
    Exp,
    Log,
    Floor,
    Ceil,
    Round,
    Min,
    Max,
    Clamp,
    Linear,
    Ease,
    Wiggle,
    PosterizeTime,
    Smooth,
}

#[derive(Debug, Clone)]
enum ExprNode {
    Number {
        value: f64,
        exceeds_safe_int: bool,
    },
    Var(VarKind),
    Unary {
        op: UnaryOp,
        operand: Box<ExprNode>,
    },
    Binary {
        op: BinaryOp,
        left: Box<ExprNode>,
        right: Box<ExprNode>,
    },
    Ternary {
        cond: Box<ExprNode>,
        then_expr: Box<ExprNode>,
        else_expr: Box<ExprNode>,
    },
    LoopOut(LoopOutMode),
    Call {
        func: MathFunc,
        args: Vec<ExprNode>,
    },
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number { value: f64, exceeds_safe_int: bool },
    Str(String),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Bang,
    Lt,
    Le,
    Gt,
    Ge,
    EqEq,
    BangEq,
    AndAnd,
    OrOr,
    Question,
    Colon,
    Comma,
    Semicolon,
    LParen,
    RParen,
}

fn sanitize_f64(value: f64, ctx: &str) -> Result<f64, TimelineError> {
    if !value.is_finite() {
        return Err(TimelineError::InvalidSpec(format!(
            "Non-finite numeric value in {ctx}"
        )));
    }
    if value == 0.0 {
        Ok(0.0)
    } else {
        Ok(value)
    }
}

fn validate_fps(fps: f64) -> Result<f64, TimelineError> {
    if !fps.is_finite() || !(MIN_EXPRESSION_FPS..=MAX_EXPRESSION_FPS).contains(&fps) {
        return Err(TimelineError::InvalidSpec(format!(
            "fps must be finite and within [{MIN_EXPRESSION_FPS}, {MAX_EXPRESSION_FPS}], got {fps}"
        )));
    }
    Ok(fps)
}

fn validate_posterize_fps(target_fps: f64) -> Result<f64, TimelineError> {
    if !target_fps.is_finite() || target_fps <= 0.0 || target_fps > MAX_POSTERIZE_FPS {
        return Err(TimelineError::InvalidSpec(format!(
            "posterizeTime target_fps must be finite and within (0, {MAX_POSTERIZE_FPS}], got {target_fps}"
        )));
    }
    Ok(target_fps)
}

/// Validates audio envelope budgets and arithmetic overflow before allocating buffers.
pub fn validate_audio_budget(
    channels: u16,
    sample_rate: u32,
    sample_len: usize,
    frame_count: usize,
    fps: f64,
) -> Result<(), TimelineError> {
    if channels != 1 && channels != 2 {
        return Err(TimelineError::InvalidSpec(format!(
            "Audio channels must be 1 or 2, got {channels}"
        )));
    }
    if !(MIN_AUDIO_SAMPLE_RATE..=MAX_AUDIO_SAMPLE_RATE).contains(&sample_rate) {
        return Err(TimelineError::InvalidSpec(format!(
            "Audio sample_rate must be within [{MIN_AUDIO_SAMPLE_RATE}, {MAX_AUDIO_SAMPLE_RATE}], got {sample_rate}"
        )));
    }
    validate_fps(fps)?;
    if frame_count == 0 || frame_count > MAX_EXPRESSION_FRAMES {
        return Err(TimelineError::InvalidSpec(format!(
            "frame_count must be within [1, {MAX_EXPRESSION_FRAMES}], got {frame_count}"
        )));
    }
    if sample_len > MAX_AUDIO_SAMPLES {
        return Err(TimelineError::InvalidSpec(format!(
            "Audio sample count exceeds limit ({sample_len} > {MAX_AUDIO_SAMPLES})"
        )));
    }
    let ch = usize::from(channels);
    if !sample_len.is_multiple_of(ch) {
        return Err(TimelineError::InvalidSpec(format!(
            "Interleaved audio sample length ({sample_len}) is not a multiple of channels ({channels})"
        )));
    }
    // Check worst-case byte size and index arithmetic overflow upfront.
    let _ = sample_len
        .checked_mul(std::mem::size_of::<f32>())
        .ok_or_else(|| TimelineError::InvalidSpec("Audio sample byte size overflow".to_string()))?;
    let _ = frame_count
        .checked_mul(std::mem::size_of::<AudioReactiveFrame>())
        .ok_or_else(|| {
            TimelineError::InvalidSpec("Audio envelope frame byte size overflow".to_string())
        })?;
    let _ = frame_count
        .checked_mul(sample_rate as usize)
        .ok_or_else(|| {
            TimelineError::InvalidSpec("Audio frame * sample_rate overflow".to_string())
        })?;
    Ok(())
}

fn tokenize(input: &str) -> Result<Vec<Token>, TimelineError> {
    if input.len() > MAX_EXPRESSION_BYTES {
        return Err(TimelineError::InvalidSpec(format!(
            "Expression byte length exceeds limit ({} > {MAX_EXPRESSION_BYTES})",
            input.len()
        )));
    }

    let bytes = input.as_bytes();
    let mut i = 0_usize;
    let mut tokens = Vec::new();

    let push_tok = |tok: Token, out: &mut Vec<Token>| -> Result<(), TimelineError> {
        if out.len() >= MAX_EXPRESSION_TOKENS {
            return Err(TimelineError::InvalidSpec(format!(
                "Expression token count exceeds limit ({MAX_EXPRESSION_TOKENS})"
            )));
        }
        out.push(tok);
        Ok(())
    };

    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match b {
            b'+' => {
                push_tok(Token::Plus, &mut tokens)?;
                i += 1;
            }
            b'-' => {
                push_tok(Token::Minus, &mut tokens)?;
                i += 1;
            }
            b'*' => {
                push_tok(Token::Star, &mut tokens)?;
                i += 1;
            }
            b'/' => {
                push_tok(Token::Slash, &mut tokens)?;
                i += 1;
            }
            b'%' => {
                push_tok(Token::Percent, &mut tokens)?;
                i += 1;
            }
            b'?' => {
                push_tok(Token::Question, &mut tokens)?;
                i += 1;
            }
            b':' => {
                push_tok(Token::Colon, &mut tokens)?;
                i += 1;
            }
            b',' => {
                push_tok(Token::Comma, &mut tokens)?;
                i += 1;
            }
            b';' => {
                push_tok(Token::Semicolon, &mut tokens)?;
                i += 1;
            }
            b'(' => {
                push_tok(Token::LParen, &mut tokens)?;
                i += 1;
            }
            b')' => {
                push_tok(Token::RParen, &mut tokens)?;
                i += 1;
            }
            b'<' => {
                if bytes.get(i + 1) == Some(&b'=') {
                    push_tok(Token::Le, &mut tokens)?;
                    i += 2;
                } else {
                    push_tok(Token::Lt, &mut tokens)?;
                    i += 1;
                }
            }
            b'>' => {
                if bytes.get(i + 1) == Some(&b'=') {
                    push_tok(Token::Ge, &mut tokens)?;
                    i += 2;
                } else {
                    push_tok(Token::Gt, &mut tokens)?;
                    i += 1;
                }
            }
            b'=' => {
                if bytes.get(i + 1) == Some(&b'=') {
                    push_tok(Token::EqEq, &mut tokens)?;
                    i += 2;
                } else {
                    return Err(TimelineError::InvalidSpec(
                        "Unexpected '=' (use '==' for comparison)".to_string(),
                    ));
                }
            }
            b'!' => {
                if bytes.get(i + 1) == Some(&b'=') {
                    push_tok(Token::BangEq, &mut tokens)?;
                    i += 2;
                } else {
                    push_tok(Token::Bang, &mut tokens)?;
                    i += 1;
                }
            }
            b'&' => {
                if bytes.get(i + 1) == Some(&b'&') {
                    push_tok(Token::AndAnd, &mut tokens)?;
                    i += 2;
                } else {
                    return Err(TimelineError::InvalidSpec(
                        "Unexpected '&' (use '&&' for logical AND)".to_string(),
                    ));
                }
            }
            b'|' => {
                if bytes.get(i + 1) == Some(&b'|') {
                    push_tok(Token::OrOr, &mut tokens)?;
                    i += 2;
                } else {
                    return Err(TimelineError::InvalidSpec(
                        "Unexpected '|' (use '||' for logical OR)".to_string(),
                    ));
                }
            }
            b'"' => {
                let start = i + 1;
                i = start;
                while i < bytes.len() && bytes[i] != b'"' {
                    if bytes[i] == b'\\' || bytes[i] < 0x20 {
                        return Err(TimelineError::InvalidSpec(
                            "Invalid character or escape sequence in string literal".to_string(),
                        ));
                    }
                    i += 1;
                }
                if i >= bytes.len() {
                    return Err(TimelineError::InvalidSpec(
                        "Unterminated string literal".to_string(),
                    ));
                }
                let s = std::str::from_utf8(&bytes[start..i]).map_err(|_| {
                    TimelineError::InvalidSpec("Invalid UTF-8 in string literal".to_string())
                })?;
                push_tok(Token::Str(s.to_string()), &mut tokens)?;
                i += 1;
            }
            b'0'..=b'9' | b'.' => {
                let start = i;
                let mut seen_dot = false;
                let mut seen_digit = false;
                while i < bytes.len() {
                    let c = bytes[i];
                    if c.is_ascii_digit() {
                        seen_digit = true;
                        i += 1;
                    } else if c == b'.' && !seen_dot {
                        seen_dot = true;
                        i += 1;
                    } else {
                        break;
                    }
                }
                if !seen_digit {
                    return Err(TimelineError::InvalidSpec(
                        "Invalid numeric literal".to_string(),
                    ));
                }
                if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
                    i += 1;
                    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                        i += 1;
                    }
                    let exp_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    if i == exp_start {
                        return Err(TimelineError::InvalidSpec(
                            "Invalid exponent in numeric literal".to_string(),
                        ));
                    }
                }
                let raw = &input[start..i];
                let parsed = raw.parse::<f64>().map_err(|_| {
                    TimelineError::InvalidSpec(format!("Invalid numeric literal: '{raw}'"))
                })?;
                let clean = sanitize_f64(parsed, &format!("literal '{raw}'"))?;
                let exceeds_safe_int = literal_exceeds_safe_int(raw, clean);
                push_tok(
                    Token::Number {
                        value: clean,
                        exceeds_safe_int,
                    },
                    &mut tokens,
                )?;
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = i;
                i += 1;
                while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                push_tok(Token::Ident(input[start..i].to_string()), &mut tokens)?;
            }
            _ => {
                return Err(TimelineError::InvalidSpec(format!(
                    "Unexpected character at byte offset {i}"
                )));
            }
        }
    }

    Ok(tokens)
}

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    node_count: usize,
    depth: usize,
    max_depth: usize,
    forbid_posterize_call: bool,
}

impl<'a> Parser<'a> {
    fn new(tokens: &'a [Token], forbid_posterize_call: bool) -> Self {
        Self {
            tokens,
            pos: 0,
            node_count: 0,
            depth: 0,
            max_depth: 0,
            forbid_posterize_call,
        }
    }

    fn peek(&self) -> Option<&'a Token> {
        self.tokens.get(self.pos)
    }

    fn bump(&mut self) -> Option<&'a Token> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn enter_depth(&mut self) -> Result<(), TimelineError> {
        self.depth += 1;
        if self.depth > self.max_depth {
            self.max_depth = self.depth;
        }
        if self.depth > MAX_EXPRESSION_DEPTH {
            return Err(TimelineError::InvalidSpec(format!(
                "Expression nesting depth exceeds limit ({MAX_EXPRESSION_DEPTH})"
            )));
        }
        Ok(())
    }

    fn leave_depth(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn alloc_node(&mut self, node: ExprNode) -> Result<ExprNode, TimelineError> {
        self.node_count += 1;
        if self.node_count > MAX_EXPRESSION_NODES {
            return Err(TimelineError::InvalidSpec(format!(
                "Expression AST node count exceeds limit ({MAX_EXPRESSION_NODES})"
            )));
        }
        Ok(node)
    }

    fn parse_ternary(&mut self) -> Result<ExprNode, TimelineError> {
        let cond = self.parse_or()?;
        if matches!(self.peek(), Some(Token::Question)) {
            self.bump();
            self.enter_depth()?;
            let then_expr = self.parse_ternary()?;
            if !matches!(self.bump(), Some(Token::Colon)) {
                self.leave_depth();
                return Err(TimelineError::InvalidSpec(
                    "Expected ':' in ternary expression".to_string(),
                ));
            }
            let else_expr = self.parse_ternary()?;
            self.leave_depth();
            self.alloc_node(ExprNode::Ternary {
                cond: Box::new(cond),
                then_expr: Box::new(then_expr),
                else_expr: Box::new(else_expr),
            })
        } else {
            Ok(cond)
        }
    }

    fn parse_or(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_and()?;
        while matches!(self.peek(), Some(Token::OrOr)) {
            self.bump();
            let rhs = self.parse_and()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op: BinaryOp::Or,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_and(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_equality()?;
        while matches!(self.peek(), Some(Token::AndAnd)) {
            self.bump();
            let rhs = self.parse_equality()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op: BinaryOp::And,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_equality(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_relational()?;
        loop {
            let op = match self.peek() {
                Some(Token::EqEq) => BinaryOp::Eq,
                Some(Token::BangEq) => BinaryOp::Ne,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_relational()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_relational(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_additive()?;
        loop {
            let op = match self.peek() {
                Some(Token::Lt) => BinaryOp::Lt,
                Some(Token::Le) => BinaryOp::Le,
                Some(Token::Gt) => BinaryOp::Gt,
                Some(Token::Ge) => BinaryOp::Ge,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_additive()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_additive(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_multiplicative()?;
        loop {
            let op = match self.peek() {
                Some(Token::Plus) => BinaryOp::Add,
                Some(Token::Minus) => BinaryOp::Sub,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_multiplicative()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_multiplicative(&mut self) -> Result<ExprNode, TimelineError> {
        let mut lhs = self.parse_unary()?;
        loop {
            let op = match self.peek() {
                Some(Token::Star) => BinaryOp::Mul,
                Some(Token::Slash) => BinaryOp::Div,
                Some(Token::Percent) => BinaryOp::Mod,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_unary()?;
            lhs = self.alloc_node(ExprNode::Binary {
                op,
                left: Box::new(lhs),
                right: Box::new(rhs),
            })?;
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<ExprNode, TimelineError> {
        let op = match self.peek() {
            Some(Token::Plus) => Some(UnaryOp::Plus),
            Some(Token::Minus) => Some(UnaryOp::Neg),
            Some(Token::Bang) => Some(UnaryOp::Not),
            _ => None,
        };
        if let Some(op) = op {
            self.bump();
            self.enter_depth()?;
            let operand = self.parse_unary()?;
            self.leave_depth();
            self.alloc_node(ExprNode::Unary {
                op,
                operand: Box::new(operand),
            })
        } else {
            self.parse_primary()
        }
    }

    fn parse_primary(&mut self) -> Result<ExprNode, TimelineError> {
        match self.bump() {
            Some(Token::Number {
                value,
                exceeds_safe_int,
            }) => {
                let (v, ovf) = (*value, *exceeds_safe_int);
                self.alloc_node(ExprNode::Number {
                    value: v,
                    exceeds_safe_int: ovf,
                })
            }
            Some(Token::LParen) => {
                self.enter_depth()?;
                let inner = self.parse_ternary()?;
                self.leave_depth();
                if !matches!(self.bump(), Some(Token::RParen)) {
                    return Err(TimelineError::InvalidSpec(
                        "Expected closing ')'".to_string(),
                    ));
                }
                Ok(inner)
            }
            Some(Token::Ident(name)) => {
                let ident = name.as_str();
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.bump(); // consume '('
                    self.parse_function_call(ident)
                } else {
                    let var = parse_var(ident)?;
                    self.alloc_node(ExprNode::Var(var))
                }
            }
            Some(Token::Str(_)) => Err(TimelineError::InvalidSpec(
                "String literals are only allowed as the mode argument to loopOut()".to_string(),
            )),
            Some(other) => Err(TimelineError::InvalidSpec(format!(
                "Unexpected token: {other:?}"
            ))),
            None => Err(TimelineError::InvalidSpec(
                "Unexpected end of expression".to_string(),
            )),
        }
    }

    fn parse_function_call(&mut self, name: &str) -> Result<ExprNode, TimelineError> {
        if name == "loopOut" {
            return self.parse_loop_out_call();
        }
        let (func, min_args, max_args) = parse_math_func(name)?;
        if func == MathFunc::PosterizeTime && self.forbid_posterize_call {
            return Err(TimelineError::InvalidSpec(
                "posterizeTime() may only be specified once as a leading directive".to_string(),
            ));
        }

        self.enter_depth()?;
        let mut args = Vec::new();
        if !matches!(self.peek(), Some(Token::RParen)) {
            loop {
                args.push(self.parse_ternary()?);
                if matches!(self.peek(), Some(Token::Comma)) {
                    self.bump();
                    continue;
                }
                break;
            }
        }
        if !matches!(self.bump(), Some(Token::RParen)) {
            self.leave_depth();
            return Err(TimelineError::InvalidSpec(format!(
                "Expected ')' after arguments to {name}()"
            )));
        }
        self.leave_depth();

        if args.len() < min_args || args.len() > max_args {
            return Err(TimelineError::InvalidSpec(format!(
                "{name}() expects {min_args}..={max_args} arguments, got {}",
                args.len()
            )));
        }
        self.alloc_node(ExprNode::Call { func, args })
    }

    fn parse_loop_out_call(&mut self) -> Result<ExprNode, TimelineError> {
        let mode = match self.peek() {
            Some(Token::RParen) => LoopOutMode::Cycle,
            Some(Token::Str(s)) => {
                let m = LoopOutMode::parse(s)?;
                self.bump();
                m
            }
            Some(_) => {
                return Err(TimelineError::InvalidSpec(
                    "loopOut() expects zero arguments or a single mode string literal".to_string(),
                ));
            }
            None => {
                return Err(TimelineError::InvalidSpec(
                    "Unterminated loopOut() call".to_string(),
                ));
            }
        };
        if !matches!(self.bump(), Some(Token::RParen)) {
            return Err(TimelineError::InvalidSpec(
                "Expected ')' after loopOut() mode argument".to_string(),
            ));
        }
        self.alloc_node(ExprNode::LoopOut(mode))
    }
}

fn parse_var(name: &str) -> Result<VarKind, TimelineError> {
    match name {
        "time" => Ok(VarKind::Time),
        "frame" => Ok(VarKind::Frame),
        "fps" => Ok(VarKind::Fps),
        "duration" => Ok(VarKind::Duration),
        "value" => Ok(VarKind::Value),
        "pi" => Ok(VarKind::Pi),
        "e" => Ok(VarKind::E),
        "audioLevel" => Ok(VarKind::AudioLevel),
        "audioBass" => Ok(VarKind::AudioBass),
        "audioMid" => Ok(VarKind::AudioMid),
        "audioTreble" => Ok(VarKind::AudioTreble),
        "audioOnset" => Ok(VarKind::AudioOnset),
        other => Err(TimelineError::InvalidSpec(format!(
            "Unknown identifier: '{other}'"
        ))),
    }
}

fn parse_math_func(name: &str) -> Result<(MathFunc, usize, usize), TimelineError> {
    match name {
        "sin" => Ok((MathFunc::Sin, 1, 1)),
        "cos" => Ok((MathFunc::Cos, 1, 1)),
        "tan" => Ok((MathFunc::Tan, 1, 1)),
        "abs" => Ok((MathFunc::Abs, 1, 1)),
        "sqrt" => Ok((MathFunc::Sqrt, 1, 1)),
        "pow" => Ok((MathFunc::Pow, 2, 2)),
        "exp" => Ok((MathFunc::Exp, 1, 1)),
        "log" => Ok((MathFunc::Log, 1, 1)),
        "floor" => Ok((MathFunc::Floor, 1, 1)),
        "ceil" => Ok((MathFunc::Ceil, 1, 1)),
        "round" => Ok((MathFunc::Round, 1, 1)),
        "min" => Ok((MathFunc::Min, 2, 2)),
        "max" => Ok((MathFunc::Max, 2, 2)),
        "clamp" => Ok((MathFunc::Clamp, 3, 3)),
        "linear" => Ok((MathFunc::Linear, 5, 5)),
        "ease" => Ok((MathFunc::Ease, 5, 5)),
        "wiggle" => Ok((MathFunc::Wiggle, 2, 4)),
        "posterizeTime" => Ok((MathFunc::PosterizeTime, 1, 1)),
        "smooth" => Ok((MathFunc::Smooth, 1, 2)),
        other => Err(TimelineError::InvalidSpec(format!(
            "Unknown function: '{other}()'"
        ))),
    }
}

fn is_const_expr(node: &ExprNode) -> bool {
    match node {
        ExprNode::Number { .. } => true,
        ExprNode::Var(VarKind::Pi | VarKind::E) => true,
        ExprNode::Var(_) | ExprNode::LoopOut(_) => false,
        ExprNode::Unary { operand, .. } => is_const_expr(operand),
        ExprNode::Binary { left, right, .. } => is_const_expr(left) && is_const_expr(right),
        ExprNode::Ternary {
            cond,
            then_expr,
            else_expr,
        } => is_const_expr(cond) && is_const_expr(then_expr) && is_const_expr(else_expr),
        ExprNode::Call { func, args } => {
            !matches!(
                func,
                MathFunc::Wiggle | MathFunc::PosterizeTime | MathFunc::Smooth
            ) && args.iter().all(is_const_expr)
        }
    }
}

fn literal_exceeds_safe_int(raw: &str, parsed: f64) -> bool {
    if parsed.abs() > MAX_WIGGLE_SEED_ABS {
        return true;
    }
    // Parse exact decimal significand and exponent to catch literals like
    // `9007199254740993.0` or `9.007199254740993e15` that round to `2^53` in f64.
    let (mantissa, exp_part) = match raw.find(['e', 'E']) {
        Some(idx) => (&raw[..idx], Some(&raw[idx + 1..])),
        None => (raw, None),
    };
    let exp: i64 = match exp_part {
        Some(s) => match s.parse::<i64>() {
            Ok(v) => v,
            Err(_) => return parsed != 0.0,
        },
        None => 0,
    };
    let mut digits = Vec::with_capacity(mantissa.len());
    let mut frac_len: i64 = 0;
    let mut after_dot = false;
    for b in mantissa.bytes() {
        if b == b'.' {
            after_dot = true;
        } else if b.is_ascii_digit() {
            digits.push(b);
            if after_dot {
                frac_len += 1;
            }
        }
    }
    // Trim leading zeros.
    let first_nz = match digits.iter().position(|&b| b != b'0') {
        Some(idx) => idx,
        None => return false, // exact 0
    };
    let mut sig = &digits[first_nz..];
    // Trim trailing zeros while adjusting effective exponent.
    let mut eff_exp = exp.saturating_sub(frac_len);
    while let Some(&last) = sig.last() {
        if last == b'0' {
            sig = &sig[..sig.len() - 1];
            eff_exp = eff_exp.saturating_add(1);
        } else {
            break;
        }
    }
    if eff_exp < 0 {
        // Non-zero fractional part; not an integer (caught later by fract() != 0.0).
        return false;
    }
    // Integer value is `sig * 10^eff_exp`. Compare exact digit count and prefix with 2^53.
    const MAX_SEED_DIGITS: &[u8] = b"9007199254740992";
    let total_digits = (sig.len() as i64).saturating_add(eff_exp);
    if total_digits < MAX_SEED_DIGITS.len() as i64 {
        return false;
    }
    if total_digits > MAX_SEED_DIGITS.len() as i64 {
        return true;
    }
    // Same length (16 digits): build exact 16-byte buffer padded with trailing zeros.
    let mut buf = [b'0'; 16];
    let copy_len = sig.len().min(16);
    buf[..copy_len].copy_from_slice(&sig[..copy_len]);
    buf.as_slice() > MAX_SEED_DIGITS
}

fn ast_depth(node: &ExprNode) -> usize {
    match node {
        ExprNode::Number { .. } | ExprNode::Var(_) | ExprNode::LoopOut(_) => 0,
        ExprNode::Unary { operand, .. } => 1 + ast_depth(operand),
        ExprNode::Binary { left, right, .. } => 1 + ast_depth(left).max(ast_depth(right)),
        ExprNode::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            1 + ast_depth(cond)
                .max(ast_depth(then_expr))
                .max(ast_depth(else_expr))
        }
        ExprNode::Call { args, .. } => 1 + args.iter().map(ast_depth).max().unwrap_or(0),
    }
}

fn eval_const_expr(node: &ExprNode) -> Result<f64, TimelineError> {
    if !is_const_expr(node) {
        return Err(TimelineError::InvalidSpec(
            "posterizeTime() directive requires a constant numeric expression".to_string(),
        ));
    }
    let dummy_kfs: [ExpressionKeyframe; 0] = [];
    let ctx = EvalContext {
        time: 0.0,
        frame: 0.0,
        fps: 24.0,
        duration: 0.0,
        value: 0.0,
        audio: AudioReactiveFrame::default(),
        keyframes: &dummy_kfs,
    };
    eval_node(node, &ctx, 0)
}

/// Parses and validates a procedural expression string into a reusable AST.
pub fn compile_expression(expression: &str) -> Result<CompiledExpression, TimelineError> {
    let tokens = tokenize(expression)?;
    if tokens.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "Expression must not be empty".to_string(),
        ));
    }

    let semi_positions: Vec<usize> = tokens
        .iter()
        .enumerate()
        .filter_map(|(idx, tok)| matches!(tok, Token::Semicolon).then_some(idx))
        .collect();

    if semi_positions.len() > 1 {
        return Err(TimelineError::InvalidSpec(
            "Multiple ';' statements are not supported (at most one posterizeTime directive)"
                .to_string(),
        ));
    }

    let (posterize_fps, expr_tokens, forbid_posterize_call) =
        if let Some(&semi_idx) = semi_positions.first() {
            let head = &tokens[..semi_idx];
            let tail = &tokens[semi_idx + 1..];
            if head.is_empty() || tail.is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "Empty statement around ';'".to_string(),
                ));
            }
            let mut hp = Parser::new(head, false);
            let dir_node = hp.parse_ternary()?;
            if hp.pos != head.len() {
                return Err(TimelineError::InvalidSpec(
                    "Unexpected trailing tokens in posterizeTime directive".to_string(),
                ));
            }
            let fps_expr = match dir_node {
                ExprNode::Call {
                    func: MathFunc::PosterizeTime,
                    mut args,
                } if args.len() == 1 => args.pop().expect("single posterizeTime arg"),
                _ => {
                    return Err(TimelineError::InvalidSpec(
                        "Only posterizeTime(target_fps) is allowed before ';'".to_string(),
                    ));
                }
            };
            let dir_depth = ast_depth(&fps_expr);
            if hp.max_depth > MAX_EXPRESSION_DEPTH || dir_depth > MAX_EXPRESSION_DEPTH {
                return Err(TimelineError::InvalidSpec(format!(
                    "posterizeTime directive nesting depth exceeds limit ({MAX_EXPRESSION_DEPTH})"
                )));
            }
            let target_fps = validate_posterize_fps(eval_const_expr(&fps_expr)?)?;
            (Some(target_fps), tail, true)
        } else {
            (None, tokens.as_slice(), false)
        };

    let mut parser = Parser::new(expr_tokens, forbid_posterize_call);
    let root = parser.parse_ternary()?;
    if parser.pos != expr_tokens.len() {
        return Err(TimelineError::InvalidSpec(
            "Unexpected trailing tokens in expression".to_string(),
        ));
    }

    let tree_depth = ast_depth(&root);
    let max_depth = parser.max_depth.max(tree_depth);
    if max_depth > MAX_EXPRESSION_DEPTH {
        return Err(TimelineError::InvalidSpec(format!(
            "Expression nesting depth exceeds limit ({MAX_EXPRESSION_DEPTH})"
        )));
    }

    Ok(CompiledExpression {
        root,
        posterize_fps,
        node_count: parser.node_count,
        max_depth,
    })
}

fn validate_and_sort_keyframes(
    keyframes: &[ExpressionKeyframe],
) -> Result<Vec<ExpressionKeyframe>, TimelineError> {
    if keyframes.len() > MAX_EXPRESSION_KEYFRAMES {
        return Err(TimelineError::InvalidSpec(format!(
            "Keyframe count exceeds limit ({} > {MAX_EXPRESSION_KEYFRAMES})",
            keyframes.len()
        )));
    }
    let mut sorted = Vec::with_capacity(keyframes.len());
    for kf in keyframes {
        if !kf.time_sec.is_finite() || kf.time_sec < 0.0 {
            return Err(TimelineError::InvalidSpec(format!(
                "Keyframe time_sec must be finite and >= 0, got {}",
                kf.time_sec
            )));
        }
        if !kf.value.is_finite() {
            return Err(TimelineError::InvalidSpec(format!(
                "Keyframe value must be finite, got {}",
                kf.value
            )));
        }
        sorted.push(ExpressionKeyframe {
            time_sec: if kf.time_sec == 0.0 { 0.0 } else { kf.time_sec },
            value: if kf.value == 0.0 { 0.0 } else { kf.value },
            easing: kf.easing,
        });
    }
    // Stable sort preserves input order; collapse duplicate timestamps keeping the last entry.
    sorted.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    let mut deduped: Vec<ExpressionKeyframe> = Vec::with_capacity(sorted.len());
    for kf in sorted {
        if let Some(last) = deduped.last_mut() {
            if last.time_sec == kf.time_sec {
                *last = kf;
                continue;
            }
        }
        deduped.push(kf);
    }
    Ok(deduped)
}

fn evaluate_keyframes_at(keyframes: &[ExpressionKeyframe], time_sec: f64) -> f64 {
    if keyframes.is_empty() {
        return 0.0;
    }
    let first = keyframes[0];
    let last = keyframes[keyframes.len() - 1];
    if time_sec <= first.time_sec {
        return first.value;
    }
    if time_sec >= last.time_sec {
        return last.value;
    }
    // `keyframes` is strictly ascending after deduplication: O(log K) lookup.
    let right_idx = keyframes.partition_point(|kf| kf.time_sec <= time_sec);
    let k0 = keyframes[right_idx - 1];
    if time_sec == k0.time_sec {
        return k0.value;
    }
    let k1 = keyframes[right_idx];
    let easing = resolve_segment_easing(k0.easing, k1.easing);
    if easing == EasingKind::Hold {
        return k0.value;
    }
    let span = k1.time_sec - k0.time_sec;
    let raw_u = ((time_sec - k0.time_sec) / span).clamp(0.0, 1.0);
    let eased = easing.apply(raw_u);
    k0.value + (k1.value - k0.value) * eased
}

fn evaluate_loop_out(
    keyframes: &[ExpressionKeyframe],
    time_sec: f64,
    mode: LoopOutMode,
) -> Result<f64, TimelineError> {
    if keyframes.is_empty() {
        return Ok(0.0);
    }
    let first = keyframes[0];
    let last = keyframes[keyframes.len() - 1];
    if keyframes.len() == 1 || time_sec <= last.time_sec {
        return sanitize_f64(evaluate_keyframes_at(keyframes, time_sec), "loopOut");
    }
    let span = last.time_sec - first.time_sec;
    if span <= 0.0 {
        return sanitize_f64(last.value, "loopOut");
    }
    let first_val = evaluate_keyframes_at(keyframes, first.time_sec);
    let last_val = last.value;
    let out = match mode {
        LoopOutMode::Cycle => {
            let rem = (time_sec - first.time_sec).rem_euclid(span);
            evaluate_keyframes_at(
                keyframes,
                (first.time_sec + rem).clamp(first.time_sec, last.time_sec),
            )
        }
        LoopOutMode::PingPong => {
            let period = 2.0 * span;
            let phase = (time_sec - first.time_sec).rem_euclid(period);
            let sample_t = if phase <= span {
                first.time_sec + phase
            } else {
                last.time_sec - (phase - span)
            };
            evaluate_keyframes_at(keyframes, sample_t.clamp(first.time_sec, last.time_sec))
        }
        LoopOutMode::Offset => {
            let elapsed = time_sec - first.time_sec;
            let cycles = (elapsed / span).floor();
            let rem = (elapsed - cycles * span).clamp(0.0, span);
            let base = evaluate_keyframes_at(keyframes, first.time_sec + rem);
            base + cycles * (last_val - first_val)
        }
        LoopOutMode::Continue => {
            let prev = keyframes
                .iter()
                .rev()
                .find(|kf| kf.time_sec < last.time_sec);
            let slope = if let Some(p) = prev {
                let seg_span = last.time_sec - p.time_sec;
                let easing = resolve_segment_easing(p.easing, last.easing);
                match easing {
                    EasingKind::Linear => (last_val - p.value) / seg_span,
                    EasingKind::Hold => 0.0,
                    _ => {
                        let eps = (seg_span * 1e-4).clamp(1e-9, 1e-4);
                        let v_prev = evaluate_keyframes_at(keyframes, last.time_sec - eps);
                        (last_val - v_prev) / eps
                    }
                }
            } else {
                0.0
            };
            last_val + slope * (time_sec - last.time_sec)
        }
    };
    sanitize_f64(out, "loopOut")
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

fn hash_lattice_1d(idx: i64, seed: u64) -> f64 {
    let h = splitmix64((idx as u64) ^ seed);
    // Use top 53 bits for exact uniform mapping into [-1.0, 1.0].
    let unit = ((h >> 11) as f64) / ((1_u64 << 53) as f64);
    unit * 2.0 - 1.0
}

fn quintic_fade(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

fn value_noise_1d(x: f64, seed: u64) -> f64 {
    let i0_f = x.floor();
    let i0 = i0_f as i64;
    let frac = x - i0_f;
    let u = quintic_fade(frac);
    let a = hash_lattice_1d(i0, seed);
    let b = hash_lattice_1d(i0.wrapping_add(1), seed);
    a + (b - a) * u
}

fn eval_wiggle(
    time_sec: f64,
    freq: f64,
    amp: f64,
    octaves_f: f64,
    seed_f: f64,
) -> Result<f64, TimelineError> {
    if !freq.is_finite() || freq < 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "wiggle freq must be finite and >= 0, got {freq}"
        )));
    }
    if !amp.is_finite() || amp < 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "wiggle amp must be finite and >= 0, got {amp}"
        )));
    }
    if !octaves_f.is_finite()
        || octaves_f.fract() != 0.0
        || !(1.0..=f64::from(MAX_WIGGLE_OCTAVES)).contains(&octaves_f)
    {
        return Err(TimelineError::InvalidSpec(format!(
            "wiggle octaves must be an integer in [1, {MAX_WIGGLE_OCTAVES}], got {octaves_f}"
        )));
    }
    if !seed_f.is_finite() || seed_f.fract() != 0.0 || seed_f.abs() > MAX_WIGGLE_SEED_ABS {
        return Err(TimelineError::InvalidSpec(format!(
            "wiggle seed must be an integer within [-2^53, 2^53], got {seed_f}"
        )));
    }
    if freq == 0.0 || amp == 0.0 {
        return Ok(0.0);
    }

    let octaves = octaves_f as u32;
    let seed = (seed_f as i64) as u64;
    let mut sum = 0.0_f64;
    let mut norm = 0.0_f64;
    let mut octave_amp = 1.0_f64;
    let mut octave_freq = freq;
    for oct in 0..octaves {
        let oct_seed = splitmix64(seed ^ u64::from(oct).wrapping_mul(0xD6E8_FEB8_6659_FD93));
        sum += octave_amp * value_noise_1d(time_sec * octave_freq, oct_seed);
        norm += octave_amp;
        octave_amp *= 0.5;
        octave_freq *= 2.0;
    }
    let normalized = (sum / norm).clamp(-1.0, 1.0);
    sanitize_f64((normalized * amp).clamp(-amp, amp), "wiggle")
}

fn eval_smooth(
    keyframes: &[ExpressionKeyframe],
    time_sec: f64,
    width_sec: f64,
    samples_f: f64,
) -> Result<f64, TimelineError> {
    if !width_sec.is_finite() || width_sec < 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "smooth width_sec must be finite and >= 0, got {width_sec}"
        )));
    }
    if !samples_f.is_finite()
        || samples_f.fract() != 0.0
        || !(1.0..=f64::from(MAX_SMOOTH_SAMPLES)).contains(&samples_f)
    {
        return Err(TimelineError::InvalidSpec(format!(
            "smooth samples must be an integer in [1, {MAX_SMOOTH_SAMPLES}], got {samples_f}"
        )));
    }
    let samples = samples_f as usize;
    if width_sec == 0.0 || samples == 1 {
        return sanitize_f64(evaluate_keyframes_at(keyframes, time_sec), "smooth");
    }
    let start_t = time_sec - width_sec * 0.5;
    let denom = (samples - 1) as f64;
    let mut acc = 0.0_f64;
    for idx in 0..samples {
        let ti = start_t + width_sec * (idx as f64 / denom);
        acc += evaluate_keyframes_at(keyframes, ti);
    }
    sanitize_f64(acc / (samples as f64), "smooth")
}

fn quantize_time(time_sec: f64, target_fps: f64, duration_sec: f64) -> f64 {
    let stepped = (time_sec * target_fps + TIME_QUANT_EPS).floor() / target_fps;
    stepped.clamp(0.0, duration_sec.max(0.0))
}

struct EvalContext<'a> {
    time: f64,
    frame: f64,
    fps: f64,
    duration: f64,
    value: f64,
    audio: AudioReactiveFrame,
    keyframes: &'a [ExpressionKeyframe],
}

fn eval_node(node: &ExprNode, ctx: &EvalContext<'_>, depth: usize) -> Result<f64, TimelineError> {
    if depth > MAX_EXPRESSION_DEPTH {
        return Err(TimelineError::InvalidSpec(format!(
            "Evaluation depth exceeds limit ({MAX_EXPRESSION_DEPTH})"
        )));
    }
    let val = match node {
        ExprNode::Number { value, .. } => *value,
        ExprNode::Var(v) => match v {
            VarKind::Time => ctx.time,
            VarKind::Frame => ctx.frame,
            VarKind::Fps => ctx.fps,
            VarKind::Duration => ctx.duration,
            VarKind::Value => ctx.value,
            VarKind::Pi => PI,
            VarKind::E => E,
            VarKind::AudioLevel => ctx.audio.level,
            VarKind::AudioBass => ctx.audio.bass,
            VarKind::AudioMid => ctx.audio.mid,
            VarKind::AudioTreble => ctx.audio.treble,
            VarKind::AudioOnset => ctx.audio.onset,
        },
        ExprNode::Unary { op, operand } => {
            let x = eval_node(operand, ctx, depth + 1)?;
            match op {
                UnaryOp::Plus => x,
                UnaryOp::Neg => -x,
                UnaryOp::Not => {
                    if x == 0.0 {
                        1.0
                    } else {
                        0.0
                    }
                }
            }
        }
        ExprNode::Binary { op, left, right } => match op {
            BinaryOp::And => {
                let l = eval_node(left, ctx, depth + 1)?;
                if l == 0.0 {
                    0.0
                } else {
                    let r = eval_node(right, ctx, depth + 1)?;
                    if r != 0.0 {
                        1.0
                    } else {
                        0.0
                    }
                }
            }
            BinaryOp::Or => {
                let l = eval_node(left, ctx, depth + 1)?;
                if l != 0.0 {
                    1.0
                } else {
                    let r = eval_node(right, ctx, depth + 1)?;
                    if r != 0.0 {
                        1.0
                    } else {
                        0.0
                    }
                }
            }
            other => {
                let l = eval_node(left, ctx, depth + 1)?;
                let r = eval_node(right, ctx, depth + 1)?;
                match other {
                    BinaryOp::Add => l + r,
                    BinaryOp::Sub => l - r,
                    BinaryOp::Mul => l * r,
                    BinaryOp::Div => {
                        if r == 0.0 {
                            return Err(TimelineError::InvalidSpec(
                                "Division by zero in expression".to_string(),
                            ));
                        }
                        l / r
                    }
                    BinaryOp::Mod => {
                        if r == 0.0 {
                            return Err(TimelineError::InvalidSpec(
                                "Modulo by zero in expression".to_string(),
                            ));
                        }
                        l % r
                    }
                    BinaryOp::Lt => f64::from(u8::from(l < r)),
                    BinaryOp::Le => f64::from(u8::from(l <= r)),
                    BinaryOp::Gt => f64::from(u8::from(l > r)),
                    BinaryOp::Ge => f64::from(u8::from(l >= r)),
                    BinaryOp::Eq => f64::from(u8::from(l == r)),
                    BinaryOp::Ne => f64::from(u8::from(l != r)),
                    BinaryOp::And | BinaryOp::Or => unreachable!(),
                }
            }
        },
        ExprNode::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            let c = eval_node(cond, ctx, depth + 1)?;
            if c != 0.0 {
                eval_node(then_expr, ctx, depth + 1)?
            } else {
                eval_node(else_expr, ctx, depth + 1)?
            }
        }
        ExprNode::LoopOut(mode) => evaluate_loop_out(ctx.keyframes, ctx.time, *mode)?,
        ExprNode::Call { func, args } => eval_func(*func, args, ctx, depth + 1)?,
    };
    sanitize_f64(val, "expression evaluation")
}

fn two_sum_err(a: f64, b: f64, s: f64) -> f64 {
    let bb = s - a;
    (a - (s - bb)) + (b - bb)
}

/// Evaluates a `wiggle` seed argument while rejecting safe-integer literals
/// exceeding `[-2^53, 2^53]` and any rounding loss in exact arithmetic.
fn eval_wiggle_seed_node(
    node: &ExprNode,
    ctx: &EvalContext<'_>,
    depth: usize,
) -> Result<f64, TimelineError> {
    if depth > MAX_EXPRESSION_DEPTH {
        return Err(TimelineError::InvalidSpec(format!(
            "Evaluation depth exceeds limit ({MAX_EXPRESSION_DEPTH})"
        )));
    }
    match node {
        ExprNode::Number {
            value,
            exceeds_safe_int,
        } => {
            if *exceeds_safe_int {
                return Err(TimelineError::InvalidSpec(
                    "wiggle seed integer literal exceeds safe range [-2^53, 2^53]".to_string(),
                ));
            }
            sanitize_f64(*value, "wiggle seed")
        }
        ExprNode::Unary { op, operand } => {
            let x = eval_wiggle_seed_node(operand, ctx, depth + 1)?;
            let out = match op {
                UnaryOp::Plus => x,
                UnaryOp::Neg => -x,
                UnaryOp::Not => {
                    if x == 0.0 {
                        1.0
                    } else {
                        0.0
                    }
                }
            };
            sanitize_f64(out, "wiggle seed")
        }
        ExprNode::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            let c = eval_node(cond, ctx, depth + 1)?;
            if c != 0.0 {
                eval_wiggle_seed_node(then_expr, ctx, depth + 1)
            } else {
                eval_wiggle_seed_node(else_expr, ctx, depth + 1)
            }
        }
        ExprNode::Binary { op, left, right } => match op {
            BinaryOp::Add | BinaryOp::Sub => {
                let l = eval_wiggle_seed_node(left, ctx, depth + 1)?;
                let r_raw = eval_wiggle_seed_node(right, ctx, depth + 1)?;
                let r = if *op == BinaryOp::Sub { -r_raw } else { r_raw };
                let s = sanitize_f64(l + r, "wiggle seed")?;
                if two_sum_err(l, r, s) != 0.0 || s.abs() > MAX_WIGGLE_SEED_ABS {
                    return Err(TimelineError::InvalidSpec(
                        "wiggle seed arithmetic lost integer precision or exceeded [-2^53, 2^53]"
                            .to_string(),
                    ));
                }
                Ok(s)
            }
            BinaryOp::Mul => {
                let l = eval_wiggle_seed_node(left, ctx, depth + 1)?;
                let r = eval_wiggle_seed_node(right, ctx, depth + 1)?;
                let p = sanitize_f64(l * r, "wiggle seed")?;
                if l.mul_add(r, -p) != 0.0 || p.abs() > MAX_WIGGLE_SEED_ABS {
                    return Err(TimelineError::InvalidSpec(
                        "wiggle seed arithmetic lost integer precision or exceeded [-2^53, 2^53]"
                            .to_string(),
                    ));
                }
                Ok(p)
            }
            _ => eval_node(node, ctx, depth),
        },
        _ => eval_node(node, ctx, depth),
    }
}

fn eval_func(
    func: MathFunc,
    args: &[ExprNode],
    ctx: &EvalContext<'_>,
    depth: usize,
) -> Result<f64, TimelineError> {
    if func == MathFunc::Wiggle {
        let freq = eval_node(&args[0], ctx, depth)?;
        let amp = eval_node(&args[1], ctx, depth)?;
        let octaves = match args.get(2) {
            Some(node) => eval_node(node, ctx, depth)?,
            None => 1.0,
        };
        let seed = match args.get(3) {
            Some(node) => eval_wiggle_seed_node(node, ctx, depth)?,
            None => 0.0,
        };
        return eval_wiggle(ctx.time, freq, amp, octaves, seed);
    }
    let mut vals = Vec::with_capacity(args.len());
    for arg in args {
        vals.push(eval_node(arg, ctx, depth)?);
    }
    let out = match func {
        MathFunc::Sin => vals[0].sin(),
        MathFunc::Cos => vals[0].cos(),
        MathFunc::Tan => {
            let r = vals[0].tan();
            if !r.is_finite() || r.abs() > 1e15 {
                return Err(TimelineError::InvalidSpec(
                    "tan() domain asymptote or overflow".to_string(),
                ));
            }
            r
        }
        MathFunc::Abs => vals[0].abs(),
        MathFunc::Sqrt => {
            if vals[0] < 0.0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "sqrt() domain error for negative input {}",
                    vals[0]
                )));
            }
            vals[0].sqrt()
        }
        MathFunc::Pow => {
            let r = vals[0].powf(vals[1]);
            sanitize_f64(r, "pow()")?
        }
        MathFunc::Exp => sanitize_f64(vals[0].exp(), "exp()")?,
        MathFunc::Log => {
            if vals[0] <= 0.0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "log() domain error for non-positive input {}",
                    vals[0]
                )));
            }
            vals[0].ln()
        }
        MathFunc::Floor => vals[0].floor(),
        MathFunc::Ceil => vals[0].ceil(),
        MathFunc::Round => vals[0].round(),
        MathFunc::Min => vals[0].min(vals[1]),
        MathFunc::Max => vals[0].max(vals[1]),
        MathFunc::Clamp => {
            let (x, lo, hi) = (vals[0], vals[1], vals[2]);
            if lo > hi {
                return Err(TimelineError::InvalidSpec(format!(
                    "clamp() requires lo <= hi, got lo={lo}, hi={hi}"
                )));
            }
            x.clamp(lo, hi)
        }
        MathFunc::Linear => {
            let (t, t_min, t_max, v1, v2) = (vals[0], vals[1], vals[2], vals[3], vals[4]);
            if t_max <= t_min {
                return Err(TimelineError::InvalidSpec(format!(
                    "linear() requires tMax > tMin, got tMin={t_min}, tMax={t_max}"
                )));
            }
            let u = ((t - t_min) / (t_max - t_min)).clamp(0.0, 1.0);
            v1 + (v2 - v1) * u
        }
        MathFunc::Ease => {
            let (t, t_min, t_max, v1, v2) = (vals[0], vals[1], vals[2], vals[3], vals[4]);
            if t_max <= t_min {
                return Err(TimelineError::InvalidSpec(format!(
                    "ease() requires tMax > tMin, got tMin={t_min}, tMax={t_max}"
                )));
            }
            let u = ((t - t_min) / (t_max - t_min)).clamp(0.0, 1.0);
            let s = u * u * (3.0 - 2.0 * u);
            v1 + (v2 - v1) * s
        }
        MathFunc::Wiggle => unreachable!("handled before eager argument evaluation"),
        MathFunc::PosterizeTime => {
            let target_fps = validate_posterize_fps(vals[0])?;
            quantize_time(ctx.time, target_fps, ctx.duration)
        }
        MathFunc::Smooth => {
            let width_sec = vals[0];
            let samples = vals.get(1).copied().unwrap_or(5.0);
            eval_smooth(ctx.keyframes, ctx.time, width_sec, samples)?
        }
    };
    sanitize_f64(out, "function call")
}

/// Evaluates an expression across `spec.frame_count` frames deterministically.
pub fn evaluate_expression_sequence(
    spec: &ExpressionSequenceSpec<'_>,
) -> Result<ExpressionSequenceResult, TimelineError> {
    let fps = validate_fps(spec.fps)?;
    if spec.frame_count == 0 || spec.frame_count > MAX_EXPRESSION_FRAMES {
        return Err(TimelineError::InvalidSpec(format!(
            "frame_count must be within [1, {MAX_EXPRESSION_FRAMES}], got {}",
            spec.frame_count
        )));
    }
    let _ = spec
        .frame_count
        .checked_mul(std::mem::size_of::<f64>())
        .ok_or_else(|| TimelineError::InvalidSpec("Output frame buffer overflow".to_string()))?;

    let duration_sec = match spec.duration_sec {
        Some(d) => {
            if !d.is_finite() || d < 0.0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "duration_sec must be finite and >= 0, got {d}"
                )));
            }
            if d == 0.0 {
                0.0
            } else {
                d
            }
        }
        None => sanitize_f64(spec.frame_count as f64 / fps, "duration_sec")?,
    };

    if let Some(audio) = spec.audio {
        for (idx, frame) in audio.iter().enumerate() {
            for (name, v) in [
                ("level", frame.level),
                ("bass", frame.bass),
                ("mid", frame.mid),
                ("treble", frame.treble),
                ("onset", frame.onset),
            ] {
                if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "audio[{idx}].{name} must be finite and within [0, 1], got {v}"
                    )));
                }
            }
        }
    }

    let keyframes = validate_and_sort_keyframes(spec.keyframes)?;
    let compiled = compile_expression(spec.expression)?;

    let mut values = Vec::with_capacity(spec.frame_count);
    let mut min_value = f64::INFINITY;
    let mut max_value = f64::NEG_INFINITY;

    for f_idx in 0..spec.frame_count {
        let raw_time = f_idx as f64 / fps;
        let (eval_time, eval_frame_idx) = if let Some(target_fps) = compiled.posterize_fps {
            let t_q = quantize_time(raw_time, target_fps, duration_sec);
            let held = ((t_q * fps + TIME_QUANT_EPS).floor() as usize).min(spec.frame_count - 1);
            (t_q, held)
        } else {
            (raw_time, f_idx)
        };

        let base_val = sanitize_f64(evaluate_keyframes_at(&keyframes, eval_time), "base value")?;
        let audio = spec
            .audio
            .and_then(|slice| slice.get(eval_frame_idx).copied())
            .map(|a| AudioReactiveFrame {
                level: if a.level == 0.0 { 0.0 } else { a.level },
                bass: if a.bass == 0.0 { 0.0 } else { a.bass },
                mid: if a.mid == 0.0 { 0.0 } else { a.mid },
                treble: if a.treble == 0.0 { 0.0 } else { a.treble },
                onset: if a.onset == 0.0 { 0.0 } else { a.onset },
            })
            .unwrap_or_default();

        let ctx = EvalContext {
            time: if eval_time == 0.0 { 0.0 } else { eval_time },
            frame: eval_frame_idx as f64,
            fps,
            duration: duration_sec,
            value: base_val,
            audio,
            keyframes: &keyframes,
        };

        let v = eval_node(&compiled.root, &ctx, 0)?;
        if v < min_value {
            min_value = v;
        }
        if v > max_value {
            max_value = v;
        }
        values.push(v);
    }

    Ok(ExpressionSequenceResult {
        values,
        posterize_fps: compiled.posterize_fps,
        min_value: sanitize_f64(min_value, "min_value")?,
        max_value: sanitize_f64(max_value, "max_value")?,
        ast_node_count: compiled.node_count,
        max_depth_used: compiled.max_depth,
    })
}

/// Direct Form II transposed biquad IIR filter section (RBJ Audio EQ Cookbook).
#[derive(Debug, Clone, Copy)]
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn low_pass(sample_rate: f64, cutoff_hz: f64, q: f64) -> Self {
        let w0 = 2.0 * PI * cutoff_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn high_pass(sample_rate: f64, cutoff_hz: f64, q: f64) -> Self {
        let w0 = 2.0 * PI * cutoff_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Extracts normalized 3-band envelopes (`bass`, `mid`, `treble`), fullband `level`,
/// and positive-flux beat `onset` from real mono or stereo PCM `f32` audio.
pub fn analyze_audio_reactive_envelopes(
    input: &AudioReactiveInput<'_>,
) -> Result<Vec<AudioReactiveFrame>, TimelineError> {
    validate_audio_budget(
        input.channels,
        input.sample_rate,
        input.samples.len(),
        input.frame_count,
        input.fps,
    )?;

    let attack_ms = input.attack_ms.unwrap_or(DEFAULT_ATTACK_MS);
    if !attack_ms.is_finite() || !(MIN_ATTACK_MS..=MAX_ATTACK_MS).contains(&attack_ms) {
        return Err(TimelineError::InvalidSpec(format!(
            "attack_ms must be finite and within [{MIN_ATTACK_MS}, {MAX_ATTACK_MS}], got {attack_ms}"
        )));
    }
    let release_ms = input.release_ms.unwrap_or(DEFAULT_RELEASE_MS);
    if !release_ms.is_finite() || !(MIN_RELEASE_MS..=MAX_RELEASE_MS).contains(&release_ms) {
        return Err(TimelineError::InvalidSpec(format!(
            "release_ms must be finite and within [{MIN_RELEASE_MS}, {MAX_RELEASE_MS}], got {release_ms}"
        )));
    }

    for (idx, &s) in input.samples.iter().enumerate() {
        if !s.is_finite() {
            return Err(TimelineError::InvalidSpec(format!(
                "Non-finite audio PCM sample at index {idx}"
            )));
        }
    }

    let sr = f64::from(input.sample_rate);
    let channels = usize::from(input.channels);
    let mono_len = input.samples.len() / channels;

    // 4th-order Linkwitz-Riley crossover filter bank (2x cascaded RBJ Butterworth).
    let mut bass_lp1 = Biquad::low_pass(sr, AUDIO_LOW_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut bass_lp2 = Biquad::low_pass(sr, AUDIO_LOW_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut mid_hp1 = Biquad::high_pass(sr, AUDIO_LOW_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut mid_hp2 = Biquad::high_pass(sr, AUDIO_LOW_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut mid_lp1 = Biquad::low_pass(sr, AUDIO_HIGH_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut mid_lp2 = Biquad::low_pass(sr, AUDIO_HIGH_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut treble_hp1 = Biquad::high_pass(sr, AUDIO_HIGH_CROSSOVER_HZ, FRAC_1_SQRT_2);
    let mut treble_hp2 = Biquad::high_pass(sr, AUDIO_HIGH_CROSSOVER_HZ, FRAC_1_SQRT_2);

    let dt = 1.0 / input.fps;
    let alpha_atk = 1.0 - (-dt / (attack_ms / 1000.0)).exp();
    let alpha_rel = 1.0 - (-dt / (release_ms / 1000.0)).exp();

    let mut env_level = 0.0_f64;
    let mut env_bass = 0.0_f64;
    let mut env_mid = 0.0_f64;
    let mut env_treble = 0.0_f64;

    let mut prev_raw_level = 0.0_f64;
    let mut prev_raw_bass = 0.0_f64;
    let mut prev_raw_mid = 0.0_f64;
    let mut prev_raw_treble = 0.0_f64;

    let mut raw_frames = Vec::with_capacity(input.frame_count);
    let mut shared_peak = 0.0_f64;
    let mut onset_peak = 0.0_f64;

    let mut cursor = 0_usize;
    for f_idx in 0..input.frame_count {
        let raw_start = ((f_idx as f64) * sr / input.fps).floor() as usize;
        let raw_end = (((f_idx + 1) as f64) * sr / input.fps).floor() as usize;
        let window_len = raw_end.saturating_sub(raw_start);
        let start = raw_start.min(mono_len);
        let end = raw_end.min(mono_len);

        // Advance cursor continuously if needed (handles non-contiguous edges).
        while cursor < start {
            let x = downmix_sample(input.samples, cursor, channels);
            let _ = bass_lp2.process(bass_lp1.process(x));
            let _ = mid_lp2.process(mid_lp1.process(mid_hp2.process(mid_hp1.process(x))));
            let _ = treble_hp2.process(treble_hp1.process(x));
            cursor += 1;
        }

        let (rms_level, rms_bass, rms_mid, rms_treble) = if window_len == 0 || start >= end {
            (0.0, 0.0, 0.0, 0.0)
        } else {
            let mut sum_l = 0.0_f64;
            let mut sum_b = 0.0_f64;
            let mut sum_m = 0.0_f64;
            let mut sum_t = 0.0_f64;
            while cursor < end {
                let x = downmix_sample(input.samples, cursor, channels);
                let b = bass_lp2.process(bass_lp1.process(x));
                let m = mid_lp2.process(mid_lp1.process(mid_hp2.process(mid_hp1.process(x))));
                let t = treble_hp2.process(treble_hp1.process(x));
                sum_l += x * x;
                sum_b += b * b;
                sum_m += m * m;
                sum_t += t * t;
                cursor += 1;
            }
            // Divide by full expected frame window length so trailing partial
            // frames are strictly zero-padded rather than energy-amplified.
            let inv = 1.0 / (window_len as f64);
            (
                (sum_l * inv).sqrt(),
                (sum_b * inv).sqrt(),
                (sum_m * inv).sqrt(),
                (sum_t * inv).sqrt(),
            )
        };

        env_level = smooth_envelope(env_level, rms_level, alpha_atk, alpha_rel);
        env_bass = smooth_envelope(env_bass, rms_bass, alpha_atk, alpha_rel);
        env_mid = smooth_envelope(env_mid, rms_mid, alpha_atk, alpha_rel);
        env_treble = smooth_envelope(env_treble, rms_treble, alpha_atk, alpha_rel);

        shared_peak = shared_peak
            .max(env_level)
            .max(env_bass)
            .max(env_mid)
            .max(env_treble);

        let flux = (rms_level - prev_raw_level).max(0.0)
            + (rms_bass - prev_raw_bass).max(0.0)
            + (rms_mid - prev_raw_mid).max(0.0)
            + (rms_treble - prev_raw_treble).max(0.0);
        if flux > onset_peak {
            onset_peak = flux;
        }

        prev_raw_level = rms_level;
        prev_raw_bass = rms_bass;
        prev_raw_mid = rms_mid;
        prev_raw_treble = rms_treble;

        raw_frames.push(AudioReactiveFrame {
            level: env_level,
            bass: env_bass,
            mid: env_mid,
            treble: env_treble,
            onset: flux,
        });
    }

    let mut out = Vec::with_capacity(input.frame_count);
    let band_norm = if shared_peak > SILENCE_RMS_EPS {
        Some(1.0 / shared_peak)
    } else {
        None
    };
    let onset_norm = if onset_peak > SILENCE_RMS_EPS {
        Some(1.0 / onset_peak)
    } else {
        None
    };

    for rf in raw_frames {
        let norm_unit = |v: f64, scale: Option<f64>| -> f64 {
            match scale {
                Some(s) => {
                    let n = (v * s).clamp(0.0, 1.0);
                    if n == 0.0 || !n.is_finite() {
                        0.0
                    } else {
                        n
                    }
                }
                None => 0.0,
            }
        };
        out.push(AudioReactiveFrame {
            level: norm_unit(rf.level, band_norm),
            bass: norm_unit(rf.bass, band_norm),
            mid: norm_unit(rf.mid, band_norm),
            treble: norm_unit(rf.treble, band_norm),
            onset: norm_unit(rf.onset, onset_norm),
        });
    }

    Ok(out)
}

fn downmix_sample(samples: &[f32], mono_idx: usize, channels: usize) -> f64 {
    if channels == 1 {
        f64::from(samples[mono_idx])
    } else {
        let base = mono_idx * 2;
        (f64::from(samples[base]) + f64::from(samples[base + 1])) * 0.5
    }
}

fn smooth_envelope(prev: f64, target: f64, alpha_atk: f64, alpha_rel: f64) -> f64 {
    let alpha = if target > prev { alpha_atk } else { alpha_rel };
    prev + alpha * (target - prev)
}
