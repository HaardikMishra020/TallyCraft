import { Component, type ReactNode } from 'react';
import { STORE } from './work.ts';

/** Shown in place of a blank page when a screen fails. What is kept in this tab may be the cause, so it can be cleared from here. */
export class Broken extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="empty broken" role="alert">
        <h1>This page could not be shown</h1>
        <p>Reload it first. If that does not help, clear the unfinished entries kept in this tab. Anything already saved in Tally stays there.</p>
        <div className="chips">
          <button className="primary" onClick={() => location.reload()}>Reload</button>
          <button onClick={() => { sessionStorage.removeItem(STORE); location.hash = 'write'; location.reload(); }}>Clear unfinished entries</button>
        </div>
        <p><small>{this.state.error.message}</small></p>
      </main>
    );
  }
}
