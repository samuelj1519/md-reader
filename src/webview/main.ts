import './styles.css';

// Scaffold placeholder: V1 renders the Markdown HTML sent by the host and reports scroll anchors.
const root = document.querySelector<HTMLElement>('#md-reader-root');
if (root !== null) {
  root.dataset['ready'] = 'true';
}
