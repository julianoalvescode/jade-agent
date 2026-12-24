/* Jade Desktop: the built-in theme palettes (data only, UMD, no DOM, no Node). Hex literals are allowed in this file and in
   themes-core.js only: every other renderer file takes its colors from the CSS variables a theme sets (test/themes-lint.test.js).
   Each palette lists the official colors of the theme; themes-core.js derives every semantic token from it and lifts any text color
   that misses WCAG AA 4.5:1 (the lifted tokens are listed in `adjusted` and documented in docs/desktop-themes.md).
   All sources below have permissive licenses (MIT, Apache-2.0, or Jade's own palettes). Names are kept as published. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeThemesData = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // Fields: bg (main surface), dim (sidebar/inputs, optional), s1 (bars, optional), s2 (cards), s3 (bubbles/selection rows), fg, muted,
  // border, accent (button fill), link, red green yellow orange blue magenta cyan, comment, ansi (16 colors, optional), syn (overrides).
  const DEFS = [
    { id: 'jade-navy', name: 'Jade Navy', mode: 'dark', radius: 8, license: 'Jade (own palette)', source: 'https://github.com/julianoalvescode/jade-agent/blob/main/site/styles.css', pinned: true,
      pal: { bg: '#0e0e26', dim: '#0b0b1d', s1: '#1a1a30', s2: '#1b1b3a', s3: '#26264a', fg: '#f1f1fa', muted: '#b7b7d0', border: '#9d9dff', accent: '#1f1fff', link: '#9d9dff',
        red: '#ff8fa3', green: '#7be0b0', yellow: '#ffd479', orange: '#ffb86b', blue: '#7ad7ff', magenta: '#b49dff', cyan: '#6fe0c8', comment: '#8f8fd6' },
      colors: { bg: '#0b0b1f', 'bg-alt': '#151530', 'bg-card': '#1b1b3a', win: '#0e0e26', bar: '#1a1a30', side: '#0b0b1d', blk: '#14143a', bubble: '#26264a', field: '#121228',
        blue: '#1f1fff', 'blue-2': '#3b3bd4', 'blue-deep': '#0a0a8f', link: '#9d9dff', text: '#f1f1fa', muted: '#b7b7d0', line: 'rgba(157, 157, 255, 0.28)',
        'on-blue': '#ffffff', strong: '#ffffff', focus: '#ffffff', 'code-bg': '#07071a', scrollbar: '#34345a', 'scrollbar-hover': '#4a4a80', chip: '#2a2a45', 'chip-hover': '#34345a',
        'ht-dot': '#b9b9d6', 'ht-bg': '#1f1fff', 'ht-eye': '#ff3a1e', scrim: 'rgba(11, 11, 31, 0.8)' } },
    { id: 'jade-light', name: 'Jade Light', mode: 'light', radius: 8, license: 'Jade (own palette)', source: 'https://github.com/julianoalvescode/jade-agent/blob/main/site/styles.css', pinned: true,
      pal: { bg: '#fafaff', dim: '#f0f0fa', s1: '#ececf8', s2: '#ffffff', s3: '#dcdcf3', fg: '#14143a', muted: '#4a4a6e', border: '#1f1fff', accent: '#1f1fff', link: '#2a2ad6',
        red: '#b3141e', green: '#0a6b2d', yellow: '#8a5a00', orange: '#9a4a00', blue: '#0a5ea8', magenta: '#6a2fb8', cyan: '#0b6b66', comment: '#5a5a85' },
      colors: { bg: '#f4f4fb', 'bg-alt': '#ebebf7', 'bg-card': '#ffffff', win: '#fafaff', bar: '#ececf8', side: '#f0f0fa', blk: '#e4e4f5', bubble: '#dcdcf3', field: '#ffffff',
        blue: '#1f1fff', 'blue-2': '#3b3bd4', link: '#2a2ad6', text: '#14143a', muted: '#4a4a6e', line: 'rgba(31, 31, 255, 0.28)' } },
    { id: 'high-contrast-dark', name: 'High Contrast Dark', mode: 'dark', radius: 4, license: 'Jade (own palette)', source: 'https://www.w3.org/TR/WCAG22/#contrast-enhanced', pinned: true,
      pal: { bg: '#000000', dim: '#000000', s1: '#0d0d0d', s2: '#101010', s3: '#1f1f1f', fg: '#ffffff', muted: '#e0e0e0', border: '#ffffff', accent: '#3d6bff', link: '#8fd0ff',
        red: '#ff9a9a', green: '#7dff9f', yellow: '#ffe066', orange: '#ffb066', blue: '#8fd0ff', magenta: '#ffa6ff', cyan: '#7df0ff', comment: '#c8c8c8' },
      colors: { bg: '#000000', 'bg-alt': '#0a0a0a', 'bg-card': '#101010', win: '#000000', bar: '#0d0d0d', side: '#000000', blk: '#161616', bubble: '#1f1f1f', field: '#000000',
        blue: '#3d6bff', 'blue-2': '#5a82ff', 'blue-deep': '#1a3fd0', link: '#8fd0ff', text: '#ffffff', muted: '#e0e0e0', line: 'rgba(255, 255, 255, 0.7)',
        'on-blue': '#000000', strong: '#ffffff', focus: '#ffffff' } },
    { id: 'high-contrast-light', name: 'High Contrast Light', mode: 'light', radius: 4, license: 'Jade (own palette)', source: 'https://www.w3.org/TR/WCAG22/#contrast-enhanced', pinned: true,
      pal: { bg: '#ffffff', dim: '#ffffff', s1: '#f2f2f2', s2: '#f5f5f5', s3: '#e0e0e0', fg: '#000000', muted: '#262626', border: '#000000', accent: '#0033cc', link: '#0033cc',
        red: '#a00000', green: '#005a1f', yellow: '#5c3d00', orange: '#7a3200', blue: '#00468c', magenta: '#5a0090', cyan: '#00535c', comment: '#3d3d3d' },
      colors: { bg: '#ffffff', 'bg-alt': '#f5f5f5', 'bg-card': '#f5f5f5', win: '#ffffff', bar: '#f2f2f2', side: '#ffffff', blk: '#ececec', bubble: '#e0e0e0', field: '#ffffff',
        blue: '#0033cc', 'blue-2': '#0027a0', 'blue-deep': '#d6e0ff', link: '#0033cc', text: '#000000', muted: '#262626', line: 'rgba(0, 0, 0, 0.75)',
        'on-blue': '#ffffff', strong: '#000000', focus: '#000000' } },
    // https://draculatheme.com/contribute and https://spec.draculatheme.com (MIT). Terminal palette: github.com/dracula/terminal-app.
    { id: 'dracula', name: 'Dracula', mode: 'dark', radius: 8, license: 'MIT', source: 'https://spec.draculatheme.com/',
      pal: { bg: '#282a36', dim: '#21222c', s2: '#343746', s3: '#44475a', fg: '#f8f8f2', muted: '#bdc0d6', border: '#6272a4', accent: '#bd93f9', link: '#8be9fd',
        red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', orange: '#ffb86c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', comment: '#6272a4',
        ansi: ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2', '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'],
        syn: { keyword: '#ff79c6', string: '#f1fa8c', number: '#bd93f9', type: '#8be9fd', func: '#50fa7b', tag: '#ff79c6', attr: '#50fa7b', regexp: '#ff5555' } } },
    // https://www.nordtheme.com/docs/colors-and-palettes (MIT). nord0-3 Polar Night, nord4-6 Snow Storm, nord7-10 Frost, nord11-15 Aurora.
    { id: 'nord', name: 'Nord', mode: 'dark', radius: 8, license: 'MIT', source: 'https://www.nordtheme.com/docs/colors-and-palettes',
      pal: { bg: '#2e3440', s2: '#3b4252', s3: '#434c5e', fg: '#d8dee9', muted: '#aab3c5', border: '#4c566a', accent: '#88c0d0', link: '#88c0d0',
        red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b', orange: '#d08770', blue: '#81a1c1', magenta: '#b48ead', cyan: '#8fbcbb', comment: '#616e88',
        ansi: ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
        syn: { keyword: '#81a1c1', string: '#a3be8c', number: '#b48ead', type: '#8fbcbb', func: '#88c0d0', tag: '#81a1c1', attr: '#8fbcbb', regexp: '#ebcb8b' } } },
    // https://github.com/atom/atom/tree/master/packages/one-dark-syntax and one-dark-ui (MIT).
    { id: 'one-dark', name: 'One Dark', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/atom/atom/tree/master/packages/one-dark-syntax',
      pal: { bg: '#282c34', dim: '#21252b', s2: '#2c313c', s3: '#3e4451', fg: '#abb2bf', muted: '#9099a8', border: '#4b5263', accent: '#61afef', link: '#61afef',
        red: '#e06c75', green: '#98c379', yellow: '#e5c07b', orange: '#d19a66', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', comment: '#5c6370',
        ansi: ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf', '#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'],
        syn: { keyword: '#c678dd', string: '#98c379', number: '#d19a66', type: '#e5c07b', func: '#61afef', tag: '#e06c75', attr: '#d19a66', regexp: '#56b6c2' } } },
    // https://ethanschoonover.com/solarized/ (MIT). base03 #002b36 ... base3 #fdf6e3.
    { id: 'solarized-dark', name: 'Solarized Dark', mode: 'dark', radius: 8, license: 'MIT', source: 'https://ethanschoonover.com/solarized/',
      pal: { bg: '#002b36', s2: '#073642', fg: '#839496', muted: '#657b83', border: '#586e75', accent: '#268bd2', link: '#268bd2',
        red: '#dc322f', green: '#859900', yellow: '#b58900', orange: '#cb4b16', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', comment: '#586e75',
        ansi: ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
        syn: { keyword: '#859900', string: '#2aa198', number: '#d33682', type: '#b58900', func: '#268bd2', tag: '#268bd2', attr: '#93a1a1', regexp: '#dc322f' } } },
    { id: 'solarized-light', name: 'Solarized Light', mode: 'light', radius: 8, license: 'MIT', source: 'https://ethanschoonover.com/solarized/',
      pal: { bg: '#fdf6e3', s2: '#eee8d5', fg: '#657b83', muted: '#586e75', border: '#93a1a1', accent: '#268bd2', link: '#268bd2',
        red: '#dc322f', green: '#859900', yellow: '#b58900', orange: '#cb4b16', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', comment: '#93a1a1',
        ansi: ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
        syn: { keyword: '#859900', string: '#2aa198', number: '#d33682', type: '#b58900', func: '#268bd2', tag: '#268bd2', attr: '#93a1a1', regexp: '#dc322f' } } },
    // https://github.com/morhetz/gruvbox (MIT/X11). Dark uses bg0 #282828, bg0_h #1d2021, bg1 #3c3836, bg2 #504945.
    { id: 'gruvbox-dark', name: 'Gruvbox Dark', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/morhetz/gruvbox',
      pal: { bg: '#282828', dim: '#1d2021', s2: '#3c3836', s3: '#504945', fg: '#ebdbb2', muted: '#a89984', border: '#665c54', accent: '#d79921', link: '#83a598',
        red: '#fb4934', green: '#b8bb26', yellow: '#fabd2f', orange: '#fe8019', blue: '#83a598', magenta: '#d3869b', cyan: '#8ec07c', comment: '#928374',
        ansi: ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984', '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'],
        syn: { keyword: '#fb4934', string: '#b8bb26', number: '#d3869b', type: '#fabd2f', func: '#b8bb26', tag: '#8ec07c', attr: '#fabd2f', regexp: '#8ec07c' } } },
    { id: 'gruvbox-light', name: 'Gruvbox Light', mode: 'light', radius: 8, license: 'MIT', source: 'https://github.com/morhetz/gruvbox',
      pal: { bg: '#fbf1c7', s2: '#ebdbb2', s3: '#d5c4a1', fg: '#3c3836', muted: '#665c54', border: '#bdae93', accent: '#af3a03', link: '#076678',
        red: '#9d0006', green: '#79740e', yellow: '#b57614', orange: '#af3a03', blue: '#076678', magenta: '#8f3f71', cyan: '#427b58', comment: '#7c6f64',
        ansi: ['#fbf1c7', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#7c6f64', '#928374', '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#3c3836'],
        syn: { keyword: '#9d0006', string: '#79740e', number: '#8f3f71', type: '#b57614', func: '#79740e', tag: '#427b58', attr: '#b57614', regexp: '#427b58' } } },
    // https://github.com/enkia/tokyo-night-vscode-theme (MIT) and https://github.com/folke/tokyonight.nvim (Apache-2.0), "night" variant.
    { id: 'tokyo-night', name: 'Tokyo Night', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/enkia/tokyo-night-vscode-theme',
      pal: { bg: '#1a1b26', dim: '#16161e', s2: '#292e42', s3: '#3b4261', fg: '#c0caf5', muted: '#a9b1d6', border: '#3b4261', accent: '#7aa2f7', link: '#7dcfff',
        red: '#f7768e', green: '#9ece6a', yellow: '#e0af68', orange: '#ff9e64', blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', comment: '#565f89',
        ansi: ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
        syn: { keyword: '#bb9af7', string: '#9ece6a', number: '#ff9e64', type: '#2ac3de', func: '#7aa2f7', tag: '#f7768e', attr: '#bb9af7', regexp: '#b4f9f8' } } },
    // https://catppuccin.com/palette/ and https://github.com/catppuccin/catppuccin (MIT). bg=base, dim=mantle, cards=surface0, rows=surface1.
    { id: 'catppuccin-latte', name: 'Catppuccin Latte', mode: 'light', radius: 8, license: 'MIT', source: 'https://github.com/catppuccin/catppuccin',
      pal: { bg: '#eff1f5', dim: '#e6e9ef', s1: '#dce0e8', s2: '#ccd0da', s3: '#bcc0cc', fg: '#4c4f69', muted: '#5c5f77', border: '#acb0be', accent: '#8839ef', link: '#1e66f5',
        red: '#d20f39', green: '#40a02b', yellow: '#df8e1d', orange: '#fe640b', blue: '#1e66f5', magenta: '#ea76cb', cyan: '#179299', comment: '#7c7f93',
        ansi: ['#5c5f77', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#acb0be', '#6c6f85', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#bcc0cc'],
        syn: { keyword: '#8839ef', string: '#40a02b', number: '#fe640b', type: '#df8e1d', func: '#1e66f5', tag: '#1e66f5', attr: '#df8e1d', regexp: '#ea76cb' } } },
    { id: 'catppuccin-frappe', name: 'Catppuccin Frappé', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/catppuccin/catppuccin',
      pal: { bg: '#303446', dim: '#292c3c', s1: '#232634', s2: '#414559', s3: '#51576d', fg: '#c6d0f5', muted: '#a5adce', border: '#626880', accent: '#ca9ee6', link: '#8caaee',
        red: '#e78284', green: '#a6d189', yellow: '#e5c890', orange: '#ef9f76', blue: '#8caaee', magenta: '#f4b8e4', cyan: '#81c8be', comment: '#838ba7',
        ansi: ['#51576d', '#e78284', '#a6d189', '#e5c890', '#8caaee', '#f4b8e4', '#81c8be', '#b5bfe2', '#626880', '#e78284', '#a6d189', '#e5c890', '#8caaee', '#f4b8e4', '#81c8be', '#a5adce'],
        syn: { keyword: '#ca9ee6', string: '#a6d189', number: '#ef9f76', type: '#e5c890', func: '#8caaee', tag: '#8caaee', attr: '#e5c890', regexp: '#f4b8e4' } } },
    { id: 'catppuccin-macchiato', name: 'Catppuccin Macchiato', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/catppuccin/catppuccin',
      pal: { bg: '#24273a', dim: '#1e2030', s1: '#181926', s2: '#363a4f', s3: '#494d64', fg: '#cad3f5', muted: '#a5adcb', border: '#5b6078', accent: '#c6a0f6', link: '#8aadf4',
        red: '#ed8796', green: '#a6da95', yellow: '#eed49f', orange: '#f5a97f', blue: '#8aadf4', magenta: '#f5bde6', cyan: '#8bd5ca', comment: '#8087a2',
        ansi: ['#494d64', '#ed8796', '#a6da95', '#eed49f', '#8aadf4', '#f5bde6', '#8bd5ca', '#b8c0e0', '#5b6078', '#ed8796', '#a6da95', '#eed49f', '#8aadf4', '#f5bde6', '#8bd5ca', '#a5adcb'],
        syn: { keyword: '#c6a0f6', string: '#a6da95', number: '#f5a97f', type: '#eed49f', func: '#8aadf4', tag: '#8aadf4', attr: '#eed49f', regexp: '#f5bde6' } } },
    { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/catppuccin/catppuccin',
      pal: { bg: '#1e1e2e', dim: '#181825', s1: '#11111b', s2: '#313244', s3: '#45475a', fg: '#cdd6f4', muted: '#a6adc8', border: '#585b70', accent: '#cba6f7', link: '#89b4fa',
        red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', orange: '#fab387', blue: '#89b4fa', magenta: '#f5c2e7', cyan: '#94e2d5', comment: '#7f849c',
        ansi: ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de', '#585b70', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8'],
        syn: { keyword: '#cba6f7', string: '#a6e3a1', number: '#fab387', type: '#f9e2af', func: '#89b4fa', tag: '#89b4fa', attr: '#f9e2af', regexp: '#f5c2e7' } } },
    // https://github.com/microsoft/vscode/tree/main/extensions/theme-monokai (MIT), after Wimer Hudson's Monokai.
    { id: 'monokai', name: 'Monokai', mode: 'dark', radius: 8, license: 'MIT', source: 'https://github.com/microsoft/vscode/tree/main/extensions/theme-monokai',
      pal: { bg: '#272822', dim: '#1e1f1c', s2: '#3e3d32', s3: '#49483e', fg: '#f8f8f2', muted: '#c2c0a8', border: '#75715e', accent: '#a6e22e', link: '#66d9ef',
        red: '#f92672', green: '#a6e22e', yellow: '#e6db74', orange: '#fd971f', blue: '#66d9ef', magenta: '#ae81ff', cyan: '#66d9ef', comment: '#88846f',
        syn: { keyword: '#f92672', string: '#e6db74', number: '#ae81ff', type: '#66d9ef', func: '#a6e22e', tag: '#f92672', attr: '#a6e22e', regexp: '#e6db74' } } },
    // https://github.com/primer/github-vscode-theme (MIT) and https://primer.style/primitives. Syntax: primer prettylights.
    { id: 'github-dark', name: 'GitHub Dark', mode: 'dark', radius: 6, license: 'MIT', source: 'https://github.com/primer/github-vscode-theme',
      pal: { bg: '#0d1117', dim: '#010409', s2: '#161b22', s3: '#21262d', fg: '#e6edf3', muted: '#8b949e', border: '#30363d', accent: '#1f6feb', link: '#58a6ff',
        red: '#ff7b72', green: '#3fb950', yellow: '#d29922', orange: '#ffa657', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', comment: '#8b949e',
        ansi: ['#484f58', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4', '#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#f0f6fc'],
        syn: { keyword: '#ff7b72', string: '#a5d6ff', number: '#79c0ff', type: '#ffa657', func: '#d2a8ff', tag: '#7ee787', attr: '#79c0ff', regexp: '#a5d6ff' } } },
    { id: 'github-light', name: 'GitHub Light', mode: 'light', radius: 6, license: 'MIT', source: 'https://github.com/primer/github-vscode-theme',
      pal: { bg: '#ffffff', dim: '#f6f8fa', s1: '#f6f8fa', s2: '#f6f8fa', s3: '#eaeef2', fg: '#1f2328', muted: '#59636e', border: '#d0d7de', accent: '#0969da', link: '#0969da',
        red: '#cf222e', green: '#1a7f37', yellow: '#9a6700', orange: '#bc4c00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', comment: '#6e7781',
        ansi: ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781', '#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
        syn: { keyword: '#cf222e', string: '#0a3069', number: '#0550ae', type: '#953800', func: '#8250df', tag: '#116329', attr: '#0550ae', regexp: '#0a3069' } } },
    // https://rosepinetheme.com/palette/ and https://github.com/rose-pine/rose-pine-theme (MIT). Terminal: rose-pine/alacritty.
    { id: 'rose-pine', name: 'Rosé Pine', mode: 'dark', radius: 8, license: 'MIT', source: 'https://rosepinetheme.com/palette/',
      pal: { bg: '#191724', s2: '#1f1d2e', s3: '#26233a', fg: '#e0def4', muted: '#908caa', border: '#403d52', accent: '#c4a7e7', link: '#9ccfd8',
        red: '#eb6f92', green: '#31748f', yellow: '#f6c177', orange: '#ebbcba', blue: '#9ccfd8', magenta: '#c4a7e7', cyan: '#9ccfd8', comment: '#6e6a86',
        ansi: ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4', '#6e6a86', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
        syn: { keyword: '#31748f', string: '#f6c177', number: '#ebbcba', type: '#9ccfd8', func: '#ebbcba', tag: '#9ccfd8', attr: '#c4a7e7', regexp: '#eb6f92' } } },
    { id: 'rose-pine-dawn', name: 'Rosé Pine Dawn', mode: 'light', radius: 8, license: 'MIT', source: 'https://rosepinetheme.com/palette/',
      pal: { bg: '#faf4ed', s2: '#fffaf3', s3: '#f2e9e1', fg: '#575279', muted: '#797593', border: '#cecacd', accent: '#907aa9', link: '#286983',
        red: '#b4637a', green: '#286983', yellow: '#ea9d34', orange: '#d7827e', blue: '#56949f', magenta: '#907aa9', cyan: '#56949f', comment: '#9893a5',
        ansi: ['#f2e9e1', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279', '#9893a5', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279'],
        syn: { keyword: '#286983', string: '#ea9d34', number: '#d7827e', type: '#56949f', func: '#d7827e', tag: '#56949f', attr: '#907aa9', regexp: '#b4637a' } } },
  ];

  /** Old theme ids that were renamed: the stored choice keeps working. */
  const ALIASES = { 'high-contrast': 'high-contrast-dark' };

  return { DEFS, ALIASES };
}));
