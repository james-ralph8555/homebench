'use client';

import React, { useMemo, useEffect, useImperativeHandle, useRef, useState } from 'react';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { acceptCompletion } from '@codemirror/autocomplete';
import { linter, setDiagnostics } from '@codemirror/lint';
import { Prec } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { hbPlaceholderSkin } from '@/editor/brandTheme';
import { duckdbLanguage } from '@/editor/duckdbLanguage';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import { formatIdent, statementAt } from '@/lib/sqlText';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

/** Insert a tab at the cursor. A selection is left to the default binding, which indents its lines. */
function insertTab({ state, dispatch }: EditorView): boolean {
  if (!state.selection.main.empty) return false;
  dispatch(state.update(state.replaceSelection('\t'), { scrollIntoView: true, userEvent: 'input' }));
  return true;
}

/** `all` runs the selection, or everything when nothing is selected. */
export type RunTarget = 'all' | 'statement';

export interface ErrorMarker {
  from: number;
  to: number;
  message: string;
}

export interface SQLEditorHandle {
  /** The SQL to run and its offset in the editor. */
  getRunText(target: RunTarget): { text: string; offset: number };
  /** Insert a table or column name at the cursor, quoted if necessary. */
  insertName(name: string, kind: 'table' | 'column'): void;
  /** Format the selection, or everything when nothing is selected. */
  format(): Promise<void>;
  focus(): void;
}

interface SQLEditorProps {
  value: string;
  onChange: (value: string) => void;
  catalog: Pick<SchemaCatalog, 'tables' | 'functions'>;
  theme: 'light' | 'dark';
  /** Editors of other query tabs stay mounted while they are hidden. */
  isVisible: boolean;
  /** Underlines the part of the text a failed query complained about. */
  errorMarker?: ErrorMarker | null;
  onRun: (target: RunTarget) => void;
  onSave: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
  /** Take the focus when it appears; a new editor starts with the cursor at the end of the text. */
  autoFocus?: boolean;
}

/** Narrower editors cannot show the large placeholder */
const WIDE_PLACEHOLDER_WIDTH = 880;

export const SQLEditor = React.forwardRef<SQLEditorHandle, SQLEditorProps>(({
  value,
  onChange,
  catalog,
  theme,
  isVisible,
  errorMarker,
  onRun,
  onSave,
  onSelectionChange,
  autoFocus
}, ref) => {
  const { tables, functions } = catalog;
  const [isNarrow, setIsNarrow] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ReactCodeMirrorRef>(null);
  // Until the editor is used its cursor sits at the very start, which is not where names should go
  const hasBeenFocused = useRef(false);

  const handle = useMemo<SQLEditorHandle>(() => ({
    getRunText(target) {
      const state = editorRef.current?.view?.state;
      if (!state) return { text: '', offset: 0 };
      const { from, to, head } = state.selection.main;
      if (target === 'statement') {
        const statement = statementAt(state.doc.toString(), head);
        return { text: statement?.text ?? '', offset: statement?.from ?? 0 };
      }
      return from === to ? { text: state.doc.toString(), offset: 0 } : { text: state.sliceDoc(from, to), offset: from };
    },

    insertName(name, kind) {
      const view = editorRef.current?.view;
      if (!view) return;
      const end = view.state.doc.length;
      const { from, to } = hasBeenFocused.current ? view.state.selection.main : { from: end, to: end };
      const previousWord = /[\p{L}\p{N}_"]+$/u.exec(view.state.sliceDoc(Math.max(0, from - 64), from))?.[0];
      // Clicking several columns in a row builds a list
      const isNameBefore = previousWord !== undefined && (previousWord.endsWith('"') || formatIdent(previousWord) === previousWord);
      const separator = previousWord === undefined ? '' : kind === 'column' && isNameBefore ? ', ' : ' ';
      const insert = separator + formatIdent(name);
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: 'input'
      });
      view.focus();
    },

    async format() {
      const view = editorRef.current?.view;
      if (!view) return;
      try {
        // Loaded on first use: the formatter is large and most sessions never need it
        const { duckdb, formatDialect } = await import('sql-formatter');
        const { doc, selection } = view.state;
        const isWholeText = selection.main.empty;
        const from = isWholeText ? 0 : selection.main.from;
        const to = isWholeText ? doc.length : selection.main.to;
        const insert = formatDialect(view.state.sliceDoc(from, to), { dialect: duckdb, keywordCase: 'upper' });
        view.dispatch({
          changes: { from, to, insert },
          selection: isWholeText
            ? { anchor: Math.min(selection.main.head, insert.length) }
            : { anchor: from, head: from + insert.length },
          userEvent: 'input.format'
        });
        view.focus();
      } catch (error) {
        // Everything after the first line is a dump of the formatter's grammar
        toast({ variant: 'error', title: 'Could not format this SQL', description: toErrorMessage(error).split('\n')[0] });
      }
    },

    focus() {
      editorRef.current?.view?.focus();
    }
  }), []);
  useImperativeHandle(ref, () => handle, [handle]);

  // Editor extensions outlive renders, so they reach the current callbacks through a ref
  const callbacks = useRef({ onRun, onSave, onSelectionChange });
  useEffect(() => {
    callbacks.current = { onRun, onSave, onSelectionChange };
  }, [onRun, onSave, onSelectionChange]);

  useEffect(() => {
    if (!isVisible) return;
    const view = editorRef.current?.view;
    callbacks.current.onSelectionChange?.(view !== undefined && !view.state.selection.main.empty);
    if (autoFocus) view?.focus();
  }, [isVisible, autoFocus]);

  const interactions = useMemo(() => {
    const command = (action: () => void) => () => {
      action();
      return true;
    };
    return [
      // Above the default keymap, which binds Mod-Enter to "insert blank line"
      Prec.highest(keymap.of([
        { key: 'Mod-Enter', run: command(() => callbacks.current.onRun('all')), preventDefault: true },
        { key: 'Mod-Shift-Enter', run: command(() => callbacks.current.onRun('statement')), preventDefault: true },
        { key: 'Mod-s', run: command(() => callbacks.current.onSave()), preventDefault: true },
        { key: 'Shift-Alt-f', run: command(() => void handle.format()), preventDefault: true },
        { key: 'Tab', run: (view) => acceptCompletion(view) || insertTab(view) },
      ])),
      // Holds the error underline; part of the base setup so it survives reconfiguration
      linter(null),
      EditorView.updateListener.of((update) => {
        if (update.focusChanged && update.view.hasFocus) hasBeenFocused.current = true;
        const hasSelection = !update.state.selection.main.empty;
        if (hasSelection === update.startState.selection.main.empty) {
          callbacks.current.onSelectionChange?.(hasSelection);
        }
      }),
    ];
  }, [handle]);

  const language = useMemo(() => duckdbLanguage(tables, functions), [tables, functions]);

  // Memoize extensions to prevent recreation on every render
  const extensions = useMemo(() => [
    interactions,
    language,
    EditorView.theme({
      '&': {
        fontSize: '14px',
      },
      '.cm-content': {
        padding: '8px 0px',
        lineHeight: '1.5', // Better readability
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace',
      },
    }),
    // Performance: Disable some features for large queries
    EditorView.lineWrapping,
    // Brand gradient placeholder + mono stack (JetBrains Mono preferred). Its
    // transparent surfaces have to win over the color theme's background.
    Prec.high(hbPlaceholderSkin),
  ], [interactions, language]);

  useEffect(() => {
    const view = editorRef.current?.view;
    if (!view) return;
    const end = view.state.doc.length;
    view.dispatch(setDiagnostics(
      view.state,
      errorMarker && errorMarker.to <= end ? [{ ...errorMarker, severity: 'error' }] : []
    ));
  }, [errorMarker]);

  // Multiline ASCII + mission statement placeholder shown when editor empty
  const hint = tables.length > 0 ? 'Write a query or pick a table.' : 'Import some data to get started!';

  const HB_ASCII = String.raw`${hint}

           .7J~.           888    888                             888888b.                          888      
     JGG~..::~YGP7.        888    888                             888  "88b                         888      
    .G#BBBGPJ^  :JGGJ^     888    888                             888  .88P                         888      
 :?PBBBBBGG5Y?7~:. .7PGY~. 8888888888 .d88b. 88888b.d88b.  .d88b. 8888888K.  .d88b. 88888b.  .d8888b88888b.  
7P?: .YG5YJYY?5Y?7~:. .~Y! 888    888d88""88b888 "888 "88bd8P  Y8b888  "Y88bd8P  Y8b888 "88bd88P"   888 "88b 
   JJ ^J5GP5?7J5GGJ!!^.    888    888888  888888  888  88888888888888    88888888888888  888888     888  888 
  .GP ^JJ5P5Y7Y5P5?!!~^    888    888Y88..88P888  888  888Y8b.    888   d88PY8b.    888  888Y88b.   888  888 
  .GP .7!!!7J7J7!!~!~^^    888    888 "Y88P" 888  888  888 "Y8888 8888888P"  "Y8888 888  888 "Y8888P888  888 
   PG!::::::.:~!~~~~~^^    
    ^!~~~^^^. ........     Privacy-by-Design SQL Workbench.
`;

  const HB_ASCII_MOBILE = String.raw`${hint}

           .7J~.           
     JGG~..::~YGP7.        
    .G#BBBGPJ^  :JGGJ^     
 :?PBBBBBGG5Y?7~:. .7PGY~. 
7P?: .YG5YJYY?5Y?7~:. .~Y! 
   JJ ^J5GP5?7J5GGJ!!^.    
  .GP ^JJ5P5Y7Y5P5?!!~^    
  .GP .7!!!7J7J7!!~!~^^    
   PG!::::::.:~!~~~~~^^   
    ^!~~~^^^. ........    
 _  _               ___              _    
| || |___ _ __  ___| _ ) ___ _ _  __| |_  
| __ / _ \ '  \/ -_) _ \/ -_) ' \/ _| ' \ 
|_||_\___/_|_|_\___|___/\___|_||_\__|_||_|
                                          
Privacy-by-Design 
SQL Workbench.
`;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      // A hidden editor has no width
      if (entry.contentRect.width > 0) setIsNarrow(entry.contentRect.width < WIDE_PLACEHOLDER_WIDTH);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={containerRef} className="stable-container no-layout-contain h-full overflow-hidden rounded-md border bg-muted/20">
      <CodeMirror
        ref={editorRef}
        value={value}
        height="100%"
        className="h-full"
        theme={theme === 'dark' ? oneDark : 'light'}
        extensions={extensions}
        onChange={onChange}
        onCreateEditor={(view) => {
          if (!autoFocus) return;
          view.dispatch({ selection: { anchor: view.state.doc.length } });
          view.focus();
        }}
        placeholder={isNarrow ? HB_ASCII_MOBILE : HB_ASCII}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          dropCursor: false,
          allowMultipleSelections: false,
          indentOnInput: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: true,
          highlightSelectionMatches: false, // Disable for performance
        }}
      />
    </div>
  );
});

SQLEditor.displayName = 'SQLEditor';
