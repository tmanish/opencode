import { createEffect, onCleanup, onMount } from "solid-js"
import { basicSetup } from "codemirror"
import { EditorView, keymap } from "@codemirror/view"
import { Compartment, EditorState } from "@codemirror/state"
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark"

export type FileEditorController = {
  getDoc: () => string
  setDoc: (content: string) => void
  focus: () => void
}

const theme = EditorView.theme(
  {
    "&": {
      backgroundColor: "transparent",
      color: "var(--v2-text-text-base)",
      fontSize: "12px",
      height: "100%",
    },
    ".cm-content": {
      fontFamily: "var(--font-family-mono)",
      caretColor: "var(--v2-text-text-accent)",
    },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--v2-text-text-accent)" },
    "&.cm-focused": { outline: "none" },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "var(--v2-text-text-muted)",
      border: "none",
      fontFamily: "var(--font-family-mono)",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 10px 0 16px",
      minWidth: "42px",
    },
    ".cm-activeLine": { backgroundColor: "var(--v2-overlay-simple-overlay-hover)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--v2-text-text-muted)" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
      backgroundColor: "var(--v2-background-bg-layer-03) !important",
    },
    ".cm-panels": {
      backgroundColor: "var(--v2-background-bg-layer-01)",
      color: "var(--v2-text-text-base)",
      borderColor: "var(--v2-border-border-muted)",
    },
    ".cm-panels input, .cm-panels button": { fontSize: "12px" },
    ".cm-searchMatch": { backgroundColor: "var(--v2-state-bg-warning)" },
    ".cm-searchMatch-selected": { backgroundColor: "var(--v2-state-bg-info)" },
  },
  { dark: true },
)

export function FileEditor(props: {
  doc: string
  filename: string
  editable: boolean
  onDocChanged?: (doc: string) => void
  onRequestSave?: () => void
  controller?: (controller: FileEditorController) => void
  class?: string
}) {
  let container!: HTMLDivElement
  let view: EditorView | undefined
  const editable = new Compartment()
  const language = new Compartment()

  onMount(() => {
    view = new EditorView({
      parent: container,
      state: EditorState.create({
        doc: props.doc,
        extensions: [
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                props.onRequestSave?.()
                return true
              },
            },
          ]),
          basicSetup,
          theme,
          syntaxHighlighting(oneDarkHighlightStyle),
          editable.of([EditorState.readOnly.of(!props.editable), EditorView.editable.of(props.editable)]),
          language.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) props.onDocChanged?.(update.state.doc.toString())
          }),
        ],
      }),
    })

    const description = LanguageDescription.matchFilename(languages, props.filename)
    if (description)
      void description.load().then((support) => {
        view?.dispatch({ effects: language.reconfigure(support) })
      })

    props.controller?.({
      getDoc: () => view?.state.doc.toString() ?? "",
      setDoc: (content) => {
        view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } })
      },
      focus: () => view?.focus(),
    })
  })

  createEffect(() => {
    const value = props.editable
    view?.dispatch({
      effects: editable.reconfigure([EditorState.readOnly.of(!value), EditorView.editable.of(value)]),
    })
  })

  onCleanup(() => view?.destroy())

  return <div ref={container} class={props.class} />
}
