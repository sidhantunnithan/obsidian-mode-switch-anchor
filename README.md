# Mode Switch Anchor

An Obsidian plugin that keeps the visible text in the same screen position when you change between Live Preview (Edit mode) and Reading view.

## Problem

When you change the mode, Obsidian keeps a line number, not a pixel position.
Reading view gives each line in a block the same part of the block height.
Edit mode uses the real height of each line.
Inside a tall block (code block, callout, long paragraph), the text can move by up to 30 pixels.

After a mode change, Obsidian also does not record the next scroll event.
A single-event scroll (for example a vim command such as `Ctrl-d` or `G`) does not update the saved position.
The next mode change then goes to the old position.

## How it works

1. Before the mode change, the plugin finds the block start nearest to the top of the window and measures its distance from the top.
2. After the mode change, the plugin scrolls until the same block is at the same distance from the top.
3. For 1.5 seconds, the plugin corrects scrolls that the user did not make. A wheel, key, mouse, or touch event stops the correction.
4. Edit mode shows each blank line. Reading view does not show blank lines. The plugin marks each Reading view section with the number of blank lines after it, and `styles.css` adds the same space below the block.

The result is exact only if your theme gives blocks the same height and the same gaps in both modes.

## Installation

### With BRAT

1. Install and enable the community plugin "BRAT".
2. Run the command "BRAT: Add a beta plugin for testing".
3. Enter `https://github.com/sidhantunnithan/obsidian-mode-switch-anchor`.

### Manual

Copy `main.js`, `manifest.json`, and `styles.css` from the latest release into `<vault>/.obsidian/plugins/mode-switch-anchor/`. Then enable the plugin in Settings → Community plugins.

## Limits

- The plugin uses Obsidian functions that are not public (`MarkdownView.setMode`, the Reading view renderer sections, the editor scroll flag). An Obsidian update can stop the plugin.
- Desktop only.
- Items in long lists can still move by 1 to 3 pixels.

## License

MIT
