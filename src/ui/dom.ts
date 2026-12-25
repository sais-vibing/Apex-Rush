type Props = Record<string, string | number | boolean | ((e: never) => void) | undefined>;
type Child = Node | string | null;

/** Small element builder. Text always goes in as text nodes, so player names can't inject markup. */
export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null));
  return el;
};

export const button = (label: string, onClick: () => void, kind: 'primary' | 'secondary' | 'quiet' = 'secondary'): HTMLButtonElement =>
  h('button', { type: 'button', class: `btn ${kind}`, onClick }, label);
