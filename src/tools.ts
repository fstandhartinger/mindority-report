/**
 * Function declarations handed to Gemini Live.
 *
 * Split out from the client so the dispatcher in session.ts and the schema
 * cannot drift apart: every name here has a matching case there.
 */
export const TOOL_DECLARATIONS = [
  {
    name: 'search_files',
    description:
      'Find files in the workspace by glob pattern, optionally filtering to files that contain a text query. This is the workhorse — start here.',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'Glob such as "**/*.ts", "src/**/*.tsx", or a directory such as "src".',
        },
        query: {
          type: 'string',
          description: 'Optional case-insensitive text to look for inside the matching files.',
        },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a file, optionally a specific line range. Output is line-numbered.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative or absolute file path.' },
        startLine: { type: 'number', description: 'First line to read (1-based).' },
        endLine: { type: 'number', description: 'Last line to read (1-based, inclusive).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_files',
    description: 'List the direct children of a directory.',
    parameters: {
      type: 'object',
      properties: {
        directory: { type: 'string', description: 'Directory to list. Defaults to the workspace root.' },
        pattern: { type: 'string', description: 'Optional glob filter applied to entry names.' },
      },
      required: [],
    },
  },
  {
    name: 'search_symbols',
    description:
      'Look up code symbols (functions, classes, interfaces) through the language server. Fast when the index is warm, empty when it is not — fall back to search_files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol name or prefix.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_file_structure',
    description:
      'Directory tree of a path. Use it on a subdirectory; on the root of a large repository it wastes the context window.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory to describe. Defaults to the workspace root.' },
      },
      required: [],
    },
  },
  {
    name: 'show_mermaid_diagram',
    description:
      'Render a Mermaid diagram in the panel. Use it for architecture, data flow, sequences and relationships.',
    parameters: {
      type: 'object',
      properties: {
        diagram: {
          type: 'string',
          description: 'Complete Mermaid source, e.g. "flowchart TD\\n  A[Client] --> B[Server]".',
        },
        caption: { type: 'string', description: 'One-line caption.' },
      },
      required: ['diagram'],
    },
  },
  {
    name: 'show_code_reference',
    description:
      'Show a clickable card that opens a file at specific lines in the editor. Use it for every file that materially shaped your answer.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        line: { type: 'number', description: 'Start line (1-based).' },
        endLine: { type: 'number', description: 'End line (1-based).' },
        description: { type: 'string', description: 'Short description of what lives there.' },
      },
      required: ['path', 'description'],
    },
  },
  {
    name: 'show_code_block',
    description: 'Display a syntax-highlighted snippet in the panel, with an optional clickable source header.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The snippet.' },
        language: { type: 'string', description: 'Language id, e.g. typescript, python.' },
        filePath: { type: 'string', description: 'Optional source path, makes the header clickable.' },
        startLine: { type: 'number', description: 'Line number the snippet starts at.' },
        caption: { type: 'string', description: 'Short caption.' },
      },
      required: ['code', 'language'],
    },
  },
  {
    name: 'show_markdown_content',
    description:
      'Display a structured markdown explainer: walkthrough outlines, overviews, reading guides. Supports headings, lists, inline code and fenced code.',
    parameters: {
      type: 'object',
      properties: {
        markdown: { type: 'string', description: 'Markdown body.' },
        title: { type: 'string', description: 'Short title for the block.' },
      },
      required: ['markdown'],
    },
  },
  {
    name: 'show_prompt',
    description:
      'Display a ready-to-copy prompt for another coding agent, with a copy button. Use when the user wants to hand work off.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The complete prompt, in markdown.' },
        targetAgent: { type: 'string', description: 'Who it is for, e.g. "Claude Code".' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'show_html_content',
    description:
      'Render custom HTML in a sandboxed frame. Use for tables, small interactive views or anything Mermaid cannot express.',
    parameters: {
      type: 'object',
      properties: {
        html: { type: 'string', description: 'Complete HTML document or fragment.' },
        caption: { type: 'string', description: 'Short caption.' },
      },
      required: ['html'],
    },
  },
  {
    name: 'generate_infographic',
    description:
      'Generate an illustrative image with the Gemini image model. Slow (several seconds) — only use it when a diagram genuinely cannot do the job.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed description of the infographic: layout, data, labels, style.',
        },
      },
      required: ['prompt'],
    },
  },
];

/** Human-readable progress text shown in the panel while a tool runs. */
export function describeToolCall(name: string, args: any): string {
  switch (name) {
    case 'search_files':
      return args?.query ? `Searching for “${args.query}”…` : `Looking for ${args?.pattern || 'files'}…`;
    case 'read_file':
      return `Reading ${args?.path || 'a file'}…`;
    case 'list_files':
      return `Listing ${args?.directory || 'the workspace'}…`;
    case 'search_symbols':
      return `Looking up ${args?.query || 'symbols'}…`;
    case 'get_file_structure':
      return `Mapping ${args?.path || 'the workspace'}…`;
    case 'generate_infographic':
      return 'Generating an infographic…';
    case 'show_mermaid_diagram':
      return 'Drawing a diagram…';
    default:
      return 'Working…';
  }
}
