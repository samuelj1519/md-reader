import mermaid from 'mermaid';
import {
  MERMAID_READY_EVENT,
  type MdReaderMermaidRuntime,
  type MermaidTheme,
} from './mermaid-types.ts';

const runtime: MdReaderMermaidRuntime = {
  async renderDiagram(id: string, source: string, theme: MermaidTheme) {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme });
    const result = await mermaid.render(id, source);
    return { svg: result.svg };
  },
};

window.__mdReaderMermaid = runtime;
window.dispatchEvent(new CustomEvent(MERMAID_READY_EVENT));
