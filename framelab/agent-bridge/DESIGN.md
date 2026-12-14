---
name: ThorVision FrameLab
description: FrameLab's human controls in the KonteX application style. A charcoal command bar, the live video, a docked inspector and four separate readings. Dark only.
colors:
  shell: "#232323"
  work: "#333333"
  panel: "#4d4d4d"
  raised: "#454545"
  inset: "#2b2b2b"
  stage: "#141414"
  ink: "#f1f1f1"
  muted: "#c8c8c8"
  faint: "#a3a3a3"
  line: "#5c5c5c"
  line-strong: "#8a8a8a"
  edge: "#000000"
  primary: "#036eb8"
  primary-hover: "#005a98"
  primary-press: "#004777"
  on-primary: "#ffffff"
  focus: "#80bfff"
  ready: "#8ac8ff"
  success: "#7bd5a1"
  warning: "#f1c56a"
  error: "#ff9ca9"
  error-surface: "#4a3a3d"
  gold: "#928263"
  gold-ink: "#d8c9a6"
  brand-gold: "#96825f"
  selected: "#3d3932"
typography:
  title:
    fontFamily: "Inter, Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "22px"
  heading:
    fontFamily: "Inter, Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: "20px"
  body:
    fontFamily: "Inter, Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  control:
    fontFamily: "Inter, Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "18px"
  caption:
    fontFamily: "Inter, Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
  product:
    fontFamily: "D-DIN, DIN Alternate, Bahnschrift, Inter, Segoe UI, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: "20px"
    letterSpacing: "0.04em"
  mono:
    fontFamily: "ui-monospace, Cascadia Mono, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "17px"
rounded:
  control: "4px"
  full: "50%"
spacing:
  2xs: "4px"
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "32px"
  select:
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "32px"
  inspector-section:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    padding: "14px 16px 16px"
  step:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
  problem:
    backgroundColor: "{colors.error-surface}"
    textColor: "{colors.ink}"
  message:
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  list-row-selected:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.ink}"
  stage:
    backgroundColor: "{colors.stage}"
    textColor: "{colors.muted}"
  command-bar:
    backgroundColor: "{colors.shell}"
    textColor: "{colors.ink}"
    height: "48px"
  status-bar:
    backgroundColor: "{colors.shell}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    height: "28px"
---

# Design System: ThorVision FrameLab

## Overview

**Creative North Star: "The Bench"**

This describes the earlier browser view, which the bridge no longer ships. The FrameLab panel is now in ThorVision Desktop, beside the camera settings (run, stop, switch, readings, analysis area), with a "FrameLab tools" dialog (describe your task, saved analyses, agent activity); this record is kept as design history. FrameLab's browser view is a KonteX tool window. It takes its greys, its compact rectangular controls and its flat planes from the ThorVision application, and its wordmark and gold from kontex.io. It is dark only. The live video is the largest thing on the screen. Beside it, a docked inspector answers three questions in a fixed order: is something wrong, what is the next step, and what is on this camera.

Four readings stay separate everywhere: **Camera**, **Video**, **Analysis** and **New analysis**. They are never merged into one compound word. In a wide window they form a status bar along the bottom; in a narrow panel they form a 2 × 2 block under the video.

The Claude Code mod (`plugins/thorvision-framelab`) no longer has a pane; `/framelab` brings the FrameLab panel forward in ThorVision Desktop.

**Key characteristics:**
- Charcoal command bar with the original KonteX wordmark and "FrameLab" in D-DIN Bold.
- ThorVision's three greys as shell, workspace and inspector. Depth is tone plus a 1px line. No shadows.
- One blue primary action per section. Gold marks selection and identity only.
- State is always a shape plus a word. Colour repeats it and never carries it alone.
- A problem always shows the device's own message, in full and selectable.

## Colors

Observed values are used as they are; the rest are application tokens chosen for this page.

### Shell (observed in ThorVision)
- **Shell** (`shell`): command bar, status bar, readings block.
- **Workspace** (`work`): the page ground around the video.
- **Panel** (`panel`): the inspector.
- **Ink** (`ink`) and **Muted** (`muted`): text and secondary text.

### Application tokens
- **Raised** (`raised`): the next-step section and the list body, one step above the panel.
- **Inset** (`inset`): fields, the device-message block.
- **Stage** (`stage`): the video ground. It stays near-black.
- **Line** (`line`) for dividers, **Line Strong** (`line-strong`) for control outlines, **Edge** (`edge`) between major planes.
- **Faint** (`faint`): reading labels and the operation message.

### Action and focus
- **Primary** (`primary`, hover `primary-hover`, pressed `primary-press`): the one filled action in a section. It is ThorVision's status blue, not the website's electric blue, which fails contrast on these greys.
- **Focus** (`focus`): the keyboard ring, 2px with a 2px offset. It is not the selection colour.
- **Ready** (`ready`): a new analysis that passed its test, a confirmation, a busy reading.

### Selection and identity
- **Gold** (`gold`) outlines the picked row; **Selected** (`selected`) fills it; **Gold Ink** (`gold-ink`) is small text on it and the radio accent.
- **Brand Gold** (`brand-gold`) is the wordmark only.

### State
- **Success** (`success`): live, running, detected.
- **Warning** (`warning`): attention, below target, stopped.
- **Error** (`error`): faults and failures. **Error Surface** (`error-surface`) is the ground of the problem section.

### Named rules
**The Four Readings Rule.** Camera, Video, Analysis and New analysis each have their own cell, in that order, in every state.

**The Shape And Word Rule.** Filled dot, ring, dashed ring, tick in a ring, triangle and crossed square each pair with a word. Removing the colour must lose nothing.

**The Gold Is Selection Rule.** Gold never marks an action, a warning or decoration.

## Typography

**UI font:** Inter (variable, 100 to 900), bundled with the removed browser view, with Segoe UI and Helvetica fallbacks.
**Product lettering:** D-DIN Bold, bundled with the removed browser view, for the word "FrameLab" only.
**Machine text:** the platform monospace, for the device's error text only.

### Hierarchy
- **Title** (600, 16/22): the confirmation question and the offline title.
- **Heading** (600, 15/20): the next step and the problem title.
- **Body** (400, 14/20): messages.
- **Control** (500, 13/18; primary 600): buttons, selects, list-section title, health word.
- **Caption** (400, 12/16): readings, help lines, row sub-lines.
- **Mono** (400, 12/17): the device message block.

Changing numbers use tabular numerals. There is no display size and no tracked uppercase label.

## Layout

**Narrow, under 900px.** One column: command bar (wraps to two rows), video at 16:10, caption, readings as a 2 × 2 block, then the inspector sections full width.

**Wide, 900px and above.** The page fills the window and does not scroll as a whole. Command bar 48px. The video column takes the remaining width and height. The inspector is 348px, scrolls by itself, and has a 1px edge on its left. The readings become a 28px status bar fixed to the bottom, with the device's operation message at its right end.

**Inspector order.** Problem (only when there is one), next step, "Analysis on this camera", then analyses left on disconnected cameras (only when there are any).

**Confirmation.** Replaces the inspector in a wide window and everything below the bar in a narrow one. Cancel takes focus.

**Offline and connecting.** The bar and one card, at most 560px wide. No video, no readings.

## Elevation and Depth

Flat. Planes differ by tone and meet at a 1px line. Emphasis is an inset 1px outline: blue for a ready step and the confirmation, error colour for a problem, gold for the picked row. No element has a shadow.

## Shapes

Controls and blocks use a 4px radius. Status dots and radio marks are circles. The stage, the bar and the inspector have square corners. Borders are 1px. Icons are inline stroke SVGs, 14px, 1.5 stroke, round caps. Reading glyphs are 12px.

## Components

### Buttons
32px high, 4px radius, 13px text. **Primary** is filled blue with white text, at most one per section. **Secondary** is transparent with a `line-strong` outline. Hover lightens the ground; pressed darkens it. Disabled keeps a readable grey label and outline. Focus is the 2px `focus` ring.

### Command bar
Wordmark, a divider, "FrameLab", then the camera name or a camera select when more than one camera is detected, then the health word with a dot at the right.

### Readings
Label in `faint`, a 12px glyph, a word in the state colour. Busy shows a small spinner in `ready`.

### Problem
A section on `error-surface` with an inset error outline. Title in the error colour, one plain sentence, the device's message in a mono block (always visible, selectable, scrolls after 180px), the time the device saved it when known, then the recovery action and "Ask your agent to fix it". A stopped analysis without a fault uses the same section without the error colours.

### Next step
A section on `raised`. A heading, one sentence, one primary button or a column of starter buttons that copy a request. A ready change gets the blue inset outline. A working step gets a spinner before the heading.

### Analysis on this camera
A section title with "Stop analysis" at its right while something is on the camera. A bordered list of native radio rows: "No analysis" first, then every analysis the device marks ready. The row on the camera says so in its sub-line. The picked row takes the gold outline and selected fill. Below: one button, "Switch analysis" (or "Stop analysis" when "No analysis" is picked), disabled until the pick differs, and one help line. Picking never changes the camera.

### Confirmation
A section with the blue inset outline: a question as the title, plain sentences, the confirming primary and Cancel.

### Video stage
Near-black, 1px edge, the image contained. While empty it centres one sentence. Under it: one caption line in `muted`, and a warning line only when needed.

## Do's and Don'ts

### Do
- Take every colour from the custom properties on `:root`.
- Keep the four readings separate and in order.
- Show the device's error text in full wherever a problem is reported, with a way to hand it to the agent.
- Keep one primary button per section.
- Honour `prefers-reduced-motion`: all transitions and animations turn off.

### Don't
- Don't add a light theme without designing every token for it.
- Don't use the website's electric blue (`#0000FF`) on these surfaces.
- Don't use gold for anything but selection and the wordmark.
- Don't show revisions, hashes or paths. If two list entries would read the same, a short id may be appended to tell them apart.
- Don't add shadows, gradients or rounded cards.
- Don't change the camera from a list pick. Every change goes through the confirmation.
