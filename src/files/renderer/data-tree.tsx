import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from '../../ui/renderer/icons';
import type { DataNode } from './formats';

// How many entries of an object, array or element show before Show More, and at each press of it.
export const PAGE = 200;
// The levels open as the tree first shows: the root's entries, and theirs.
const OPEN_LEVELS = 2;

// The colour of a value by its type, from the syntax colours of the tokens.
const valueColours = {
  string: 'text-[var(--syntax-string)]',
  number: 'text-[var(--syntax-number)]',
  boolean: 'text-[var(--syntax-constant)]',
  null: 'text-[var(--syntax-constant)]',
  date: 'text-[var(--syntax-constant)]',
} as const;

// What names an entry: an object's key, which a copy of the tree keeps, or an array item's index,
// which a JSON tree only shows, since JSON writes none; null for an element's children.
type Label = { text: string; copied: boolean } | null;

// A data file as a folding tree (ADR-0018), as browsers show JSON and XML: objects, arrays and
// elements fold and unfold, a folded one saying how many entries it holds, keys and attributes in
// ink, values in the syntax colours by type, and the first two levels open. Each holds its entries a
// page at a time. A JSON tree reads as JSON, so that a copy of it parses: its keys quoted, its
// numbers as written, and its array indices drawn by the style, which a copy leaves out.
export function DataTree({ root, json }: { root: DataNode; json: boolean }) {
  return (
    <ul role="tree" className="font-mono text-[12px]/[1.7] text-ink select-text">
      <TreeEntry node={root} label={null} level={0} json={json} separator="" />
    </ul>
  );
}

function TreeEntry({
  node,
  label,
  level,
  json,
  separator,
}: {
  node: DataNode;
  label: Label;
  level: number;
  json: boolean;
  separator: '' | ',';
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(level < OPEN_LEVELS);
  const [shown, setShown] = useState(PAGE);
  const children = useMemo(() => childrenOf(node, json), [node, json]);
  const key =
    label === null ? null : label.copied ? (
      <>
        <span className="whitespace-pre-wrap text-ink">{label.text}</span>
        <span className="text-faint">: </span>
      </>
    ) : (
      // Drawn from its attribute by the style, which no selection or copy of the tree includes.
      <span
        data-index={`${label.text}: `}
        className="text-faint before:content-[attr(data-index)]"
      />
    );
  if (children === null) {
    return (
      <li
        role="treeitem"
        aria-selected={false}
        className="pl-[18px] break-words whitespace-pre-wrap"
      >
        {key}
        <Leaf node={node} />
        {separator && <span className="text-faint">{separator}</span>}
      </li>
    );
  }
  const count = children.length;
  const closing = closingOf(node) + separator;
  return (
    <li role="treeitem" aria-selected={false} aria-expanded={open}>
      <button
        type="button"
        onClick={() => {
          setOpen(!open);
        }}
        className="flex max-w-full items-start gap-0.5 rounded-sm text-left hover:bg-hover"
      >
        <span className="mt-[3px] grid size-4 shrink-0 place-items-center text-faint">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
        <span className="min-w-0 break-words">
          {key}
          <Opening node={node} />
          {!open && (
            <span className="text-faint">
              {' '}
              {t('files.tree.count', { count })}
              {closing}
            </span>
          )}
        </span>
      </button>
      {open && (
        <>
          <ul role="group" className="ml-[7px] border-l border-dashed border-line pl-[9px]">
            {children.slice(0, shown).map(([childLabel, child], index) => (
              <TreeEntry
                key={index}
                node={child}
                label={childLabel}
                level={level + 1}
                json={json}
                separator={json && index + 1 < count ? ',' : ''}
              />
            ))}
            {count > shown && (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setShown(shown + PAGE);
                  }}
                  className="ml-[18px] rounded-sm px-1 text-faint hover:bg-hover hover:text-ink"
                >
                  {t('files.tree.more', {
                    count: Math.min(PAGE, count - shown),
                    left: count - shown,
                  })}
                </button>
              </li>
            )}
          </ul>
          <div className="pl-[18px] text-faint">{closing}</div>
        </>
      )}
    </li>
  );
}

// What an object, array or element holds, each entry with what names it: a key, JSON's quoted; an
// index, which JSON only shows; or none for an element's children. Null for a value.
function childrenOf(node: DataNode, json: boolean): [Label, DataNode][] | null {
  switch (node.kind) {
    case 'object':
      return node.entries.map(([key, entry]) => [
        { text: json ? JSON.stringify(key) : key, copied: true },
        entry,
      ]);
    case 'array':
      return node.items.map((item, index) => [{ text: String(index), copied: !json }, item]);
    case 'element':
      return node.children.map((child) => [null, child]);
    default:
      return null;
  }
}

// How an object, array or element opens: its brace, its bracket, or its start tag with its
// attributes.
function Opening({ node }: { node: DataNode }): ReactNode {
  switch (node.kind) {
    case 'object':
      return <span className="text-faint">{'{'}</span>;
    case 'array':
      return <span className="text-faint">{'['}</span>;
    case 'element':
      return (
        <>
          <span className="text-faint">{'<'}</span>
          <span className="text-[var(--syntax-keyword)]">{node.name}</span>
          {node.attributes.map(([name, value]) => (
            <span key={name}>
              {' '}
              <span className="text-ink">{name}</span>
              <span className="text-faint">=</span>
              <span className={valueColours.string}>"{value}"</span>
            </span>
          ))}
          <span className="text-faint">{'>'}</span>
        </>
      );
    default:
      return null;
  }
}

function closingOf(node: DataNode): string {
  switch (node.kind) {
    case 'object':
      return '}';
    case 'array':
      return ']';
    case 'element':
      return `</${node.name}>`;
    default:
      return '';
  }
}

// A value in its type's colour, a string in quotes; an element's text as it is.
function Leaf({ node }: { node: DataNode }) {
  if (node.kind === 'text') return <span>{node.text}</span>;
  if (node.kind !== 'value') return null;
  return (
    <span className={valueColours[node.type]}>
      {node.type === 'string' ? JSON.stringify(node.text) : node.text}
    </span>
  );
}
