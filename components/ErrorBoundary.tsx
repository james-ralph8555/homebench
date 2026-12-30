'use client';

import React from 'react';
import { Button } from '@/components/ui/Button';
import { logger } from '@/lib/logger';
import { toErrorMessage } from '@/lib/utils';

interface ErrorBoundaryProps {
  /** What stops working when this fails, such as "The dashboard" */
  name: string;
  /** Tries again when this changes, for example because there is something else to show */
  resetKey?: unknown;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: unknown;
  hasFailed: boolean;
}

/** Keeps an error while drawing one part of the page from taking the rest down with it. */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, hasFailed: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error, hasFailed: true };
  }

  componentDidCatch(error: unknown): void {
    logger.error(`${this.props.name} failed:`, error);
  }

  componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.hasFailed && previous.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ error: null, hasFailed: false });

  render(): React.ReactNode {
    if (!this.state.hasFailed) return this.props.children;
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
        <div>
          <h3 className="font-semibold">{this.props.name} stopped working</h3>
          <p className="mt-1 max-w-prose whitespace-pre-wrap break-words text-sm text-muted-foreground">Your data and queries are not affected. {toErrorMessage(this.state.error)}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={this.reset}>Try again</Button>
      </div>
    );
  }
}
