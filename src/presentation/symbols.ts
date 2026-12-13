// The sandboxed renderer loads this script locally, without an icon font or CDN.
namespace SymbolsUI {
  const shapes = {
    sidebar:
      "M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Zm5 0v17",
    layers: "m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5",
    library: "M4 4v16M8 4v16m4-16v16m3-15 5 14",
    folder:
      "M2.5 18V6a2 2 0 0 1 2-2H10l2.5 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z",
    open: "M2 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v2M2 18l3-7h17l-3 9H4a2 2 0 0 1-2-2Z",
    branch:
      "M6 3v13m0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5Zm0 0c0-6 12-1 12-8m0 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Z",
    fork: "M5 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5ZM19 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5ZM5 8v2q0 2 2 2h10q2 0 2-2V8m-7 4v4m0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5Z",
    window:
      "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM2 9h20M6 6.5h.1m3 0h.1",
    sliders:
      "M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M10 4a2 2 0 1 1 0 4 2 2 0 1 1 0-4ZM16 10a2 2 0 1 1 0 4 2 2 0 1 1 0-4ZM8 16a2 2 0 1 1 0 4 2 2 0 1 1 0-4Z",
    plug: "m14 3-3 3m10 4-3 3M9 4l11 11M6 21l4-4m1-11-3 3a5 5 0 0 0 7 7l3-3",
    search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5",
    refresh: "M20.5 10a8.5 8.5 0 1 0-.7 6M21 4v6h-6",
    close: "m6 6 12 12M6 18 18 6",
    plus: "M5 12h14m-7-7v14",
    arrow: "M6 18 18 6M7 6h11v11",
    copy: "M10 9h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm5-3V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h.5",
    export: "M4 13v6q0 2 2 2h12q2 0 2-2v-6M12 15V3M7 8l5-5 5 5",
    import: "M4 14v5q0 2 2 2h12q2 0 2-2v-5M12 3v12M7 10l5 5 5-5",
  };
  export function icon(name: keyof typeof shapes) {
    return `<svg aria-hidden="true" class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${shapes[name]}"/></svg>`;
  }
}
