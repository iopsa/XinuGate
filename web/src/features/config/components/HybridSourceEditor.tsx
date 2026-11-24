import { useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { IconChevronDown, IconChevronUp, IconSearch } from '@/components/ui/icons';
import styles from './HybridSourceEditor.module.scss';

type Props = {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  placeholder: string;
};

// A plain textarea editor keeps the panel dependency-light. Full YAML support
// (comments, multi-document files, arbitrary fields) is preserved because the
// text is sent to the backend unchanged, apart from locked-path restoration.
export function HybridSourceEditor({ value, onChange, disabled, placeholder }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState(0);

  const matches = query
    ? value
        .split('\n')
        .map((line, index) => ({ line, index }))
        .filter((entry) => entry.line.toLowerCase().includes(query.toLowerCase()))
    : [];

  const selectMatch = (direction: 1 | -1) => {
    if (matches.length === 0) return;
    const next = (position + direction + matches.length) % matches.length;
    setPosition(next);
    const target = matches[next];
    const textarea = textareaRef.current;
    if (!textarea || !target) return;
    const start = value.split('\n').slice(0, target.index).join('\n').length + (target.index ? 1 : 0);
    textarea.focus();
    textarea.setSelectionRange(start, start + target.line.length);
    const lineHeight = 20;
    textarea.scrollTop = Math.max(0, target.index * lineHeight - textarea.clientHeight / 2);
  };

  const searchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      selectMatch(event.shiftKey ? -1 : 1);
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <Input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPosition(0);
          }}
          onKeyDown={searchKeyDown}
          placeholder="Search source (Enter for next, Shift+Enter for previous)"
          aria-label="Search source"
          disabled={disabled}
          rightElement={<IconSearch size={14} />}
        />
        <span className={styles.count}>
          {query ? `${matches.length ? position + 1 : 0} / ${matches.length}` : ''}
        </span>
        <Button variant="secondary" size="sm" onClick={() => selectMatch(-1)} disabled={!matches.length}>
          <IconChevronUp size={14} />
        </Button>
        <Button variant="secondary" size="sm" onClick={() => selectMatch(1)} disabled={!matches.length}>
          <IconChevronDown size={14} />
        </Button>
      </div>
      <textarea
        ref={textareaRef}
        className={styles.editor}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        spellCheck={false}
        aria-label="config document source"
        data-testid="hybrid-source-editor"
      />
    </div>
  );
}
