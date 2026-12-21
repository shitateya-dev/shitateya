use serde::{Deserialize, Serialize};

use super::ProjectError;

const fn default_levels_gamma() -> f64 {
    1.0
}

const fn default_levels_white() -> f64 {
    255.0
}

/// Photoshop-compatible per-channel Levels specification in 8-bit `[0..255]` tone space.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LevelsChannel {
    /// Input black clip point in `[0.0, 254.0]`.
    #[serde(default, alias = "inputBlack", alias = "input_black")]
    pub in_black: f64,
    /// Midtone gamma in `[0.1, 10.0]` (`1.0` = neutral, `> 1.0` brightens midtones).
    #[serde(default = "default_levels_gamma")]
    pub gamma: f64,
    /// Input white clip point in `[1.0, 255.0]` (must be strictly greater than `in_black`).
    #[serde(
        default = "default_levels_white",
        alias = "inputWhite",
        alias = "input_white"
    )]
    pub in_white: f64,
    /// Output black floor in `[0.0, 255.0]`.
    #[serde(default, alias = "outputBlack", alias = "output_black")]
    pub out_black: f64,
    /// Output white ceiling in `[0.0, 255.0]`.
    #[serde(
        default = "default_levels_white",
        alias = "outputWhite",
        alias = "output_white"
    )]
    pub out_white: f64,
}

impl Default for LevelsChannel {
    fn default() -> Self {
        Self {
            in_black: 0.0,
            gamma: 1.0,
            in_white: 255.0,
            out_black: 0.0,
            out_white: 255.0,
        }
    }
}

impl LevelsChannel {
    pub fn is_identity(&self) -> bool {
        self.in_black.abs() <= 1e-6
            && (self.gamma - 1.0).abs() <= 1e-6
            && (self.in_white - 255.0).abs() <= 1e-6
            && self.out_black.abs() <= 1e-6
            && (self.out_white - 255.0).abs() <= 1e-6
    }

    pub fn validate(&self, channel_name: &str) -> Result<(), ProjectError> {
        let checks = [
            ("in_black", self.in_black, 0.0, 254.0),
            ("gamma", self.gamma, 0.1, 10.0),
            ("in_white", self.in_white, 1.0, 255.0),
            ("out_black", self.out_black, 0.0, 255.0),
            ("out_white", self.out_white, 0.0, 255.0),
        ];
        for (field, val, min, max) in checks {
            if !val.is_finite() || val < min || val > max {
                return Err(ProjectError::InvalidSpec(format!(
                    "levels.{channel_name}.{field} must be finite and within [{min}, {max}]"
                )));
            }
        }
        if self.in_white <= self.in_black {
            return Err(ProjectError::InvalidSpec(format!(
                "levels.{channel_name}.in_white ({}) must be greater than in_black ({})",
                self.in_white, self.in_black
            )));
        }
        Ok(())
    }
}

/// Multi-channel non-destructive Levels adjustment (Master RGB + individual R/G/B channels).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct LevelsAdjustment {
    #[serde(default)]
    pub rgb: LevelsChannel,
    #[serde(default)]
    pub r: LevelsChannel,
    #[serde(default)]
    pub g: LevelsChannel,
    #[serde(default)]
    pub b: LevelsChannel,
}

impl LevelsAdjustment {
    pub fn rgb_only(
        in_black: f64,
        gamma: f64,
        in_white: f64,
        out_black: f64,
        out_white: f64,
    ) -> Self {
        Self {
            rgb: LevelsChannel {
                in_black,
                gamma,
                in_white,
                out_black,
                out_white,
            },
            ..Self::default()
        }
    }

    pub fn is_identity(&self) -> bool {
        self.rgb.is_identity()
            && self.r.is_identity()
            && self.g.is_identity()
            && self.b.is_identity()
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        self.rgb.validate("rgb")?;
        self.r.validate("r")?;
        self.g.validate("g")?;
        self.b.validate("b")?;
        Ok(())
    }
}

/// Single HSL band offset (`hue` in degrees `[-180, 180]`, `saturation`/`lightness` in `[-100, 100]`).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct HslBandAdjustment {
    #[serde(default, alias = "hue_deg", alias = "hueDeg")]
    pub hue: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub lightness: f64,
}

impl HslBandAdjustment {
    pub fn is_identity(&self) -> bool {
        self.hue.abs() <= 1e-6 && self.saturation.abs() <= 1e-6 && self.lightness.abs() <= 1e-6
    }

    pub fn validate(&self, band_name: &str) -> Result<(), ProjectError> {
        let checks = [
            ("hue", self.hue, -180.0, 180.0),
            ("saturation", self.saturation, -100.0, 100.0),
            ("lightness", self.lightness, -100.0, 100.0),
        ];
        for (field, val, min, max) in checks {
            if !val.is_finite() || val < min || val > max {
                return Err(ProjectError::InvalidSpec(format!(
                    "hsl.{band_name}.{field} must be finite and within [{min}, {max}]"
                )));
            }
        }
        Ok(())
    }
}

/// Master + 8-band selective HSL mixer matching the Photo Inspector UI 1:1.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct HslAdjustment {
    #[serde(default)]
    pub master: HslBandAdjustment,
    #[serde(default)]
    pub red: HslBandAdjustment,
    #[serde(default)]
    pub orange: HslBandAdjustment,
    #[serde(default)]
    pub yellow: HslBandAdjustment,
    #[serde(default)]
    pub green: HslBandAdjustment,
    #[serde(default)]
    pub aqua: HslBandAdjustment,
    #[serde(default)]
    pub blue: HslBandAdjustment,
    #[serde(default)]
    pub purple: HslBandAdjustment,
    #[serde(default)]
    pub magenta: HslBandAdjustment,
}

impl HslAdjustment {
    pub fn master_only(hue: f64, saturation: f64, lightness: f64) -> Self {
        Self {
            master: HslBandAdjustment {
                hue,
                saturation,
                lightness,
            },
            ..Self::default()
        }
    }

    pub fn is_identity(&self) -> bool {
        self.master.is_identity()
            && self.red.is_identity()
            && self.orange.is_identity()
            && self.yellow.is_identity()
            && self.green.is_identity()
            && self.aqua.is_identity()
            && self.blue.is_identity()
            && self.purple.is_identity()
            && self.magenta.is_identity()
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        self.master.validate("master")?;
        self.red.validate("red")?;
        self.orange.validate("orange")?;
        self.yellow.validate("yellow")?;
        self.green.validate("green")?;
        self.aqua.validate("aqua")?;
        self.blue.validate("blue")?;
        self.purple.validate("purple")?;
        self.magenta.validate("magenta")?;
        Ok(())
    }
}
