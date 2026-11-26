import { describe, expect, spyOn, test } from 'bun:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { ErrorBoundaryInner } from '../src/components/common/ErrorBoundary';
import en from '../src/i18n/locales/en.json';
import { readFileSync } from 'node:fs';

// How the boundary is exercised here, and why:
// React's server renderers (renderToStaticMarkup AND renderToReadableStream)
// cannot exercise an error boundary — the streaming renderer only recovers
// inside <Suspense>, so a thrown render error is fatal there even with a
// boundary present (verified against react-dom 19 in this repo). The
// boundary's real runtime is the browser, which has no DOM harness in this
// repo (no happy-dom/jsdom). So tests drive the boundary class directly:
// derive the error state, render the instance, and assert the output.
// The only link left to React itself is that it calls
// getDerivedStateFromError when a child throws on the client — framework
// behaviour, covered by React's own tests.

const t = ((key: string) => {
  const [section, name] = key.split('.');
  const table = (en as Record<string, Record<string, string>>)[section];
  return table?.[name] ?? key;
}) as unknown as TFunction;

const renderInstance = (instance: ErrorBoundaryInner): string => {
  const element = instance.render() as ReactElement;
  return renderToStaticMarkup(element);
};

describe('ErrorBoundary', () => {
  test('getDerivedStateFromError turns a thrown error into error state', () => {
    const error = new Error('boom-test');
    expect(ErrorBoundaryInner.getDerivedStateFromError(error)).toEqual({
      hasError: true,
      error,
    });
  });

  test('renders the fallback UI once in error state', () => {
    const instance = new ErrorBoundaryInner({ t, children: null });
    instance.state = { hasError: true, error: new Error('boom-test') };
    const markup = renderInstance(instance);
    expect(markup).toContain('Something went wrong');
    expect(markup).toContain('Reload page');
    expect(markup).toContain('Back to Dashboard');
    expect(markup).toContain('boom-test');
    expect(markup).toContain('role="alert"');
  });

  test('renders children normally when there is no error', () => {
    const instance = new ErrorBoundaryInner({
      t,
      children: createElement('span', null, 'hello'),
    });
    const markup = renderInstance(instance);
    expect(markup).toContain('hello');
    expect(markup).not.toContain('Something went wrong');
  });

  test('componentDidCatch reports the crash instead of swallowing it', () => {
    const instance = new ErrorBoundaryInner({ t, children: null });
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      instance.componentDidCatch(new Error('boom-test'), { componentStack: 'at Child' });
      expect(errorSpy).toHaveBeenCalled();
      const firstCall = String(errorSpy.mock.calls[0]?.[0] ?? '');
      expect(firstCall).toContain('XinuGate console crashed');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('main.tsx mounts the whole app inside the boundary', () => {
    const mainSource = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
    expect(mainSource).toContain('<ErrorBoundary>');
    expect(mainSource).toContain('<App />');
    expect(mainSource).toContain('</ErrorBoundary>');
  });
});
