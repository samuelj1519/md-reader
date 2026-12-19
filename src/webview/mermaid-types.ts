export type MermaidTheme = 'dark' | 'default';

interface MermaidRenderOutput {
  readonly svg: string;
}

export interface MdReaderMermaidRuntime {
  readonly renderDiagram: (
    id: string,
    source: string,
    theme: MermaidTheme,
  ) => Promise<MermaidRenderOutput>;
}

export const MERMAID_READY_EVENT = 'md-reader:mermaid-ready';

declare global {
  interface Window {
    __mdReaderMermaid?: MdReaderMermaidRuntime;
  }
}
