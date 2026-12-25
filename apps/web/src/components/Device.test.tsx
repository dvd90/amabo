// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Device } from './Device.js';
import { useGame } from '../store/useGame.js';

afterEach(cleanup);

describe('<Device> (M8)', () => {
  it('renders the three physical buttons and an empty Amarium prompt', () => {
    useGame.setState({ creature: null, screen: 'home' });
    render(<Device />);
    expect(screen.getByLabelText('A: next screen')).toBeTruthy();
    expect(screen.getByLabelText('B: confirm')).toBeTruthy();
    expect(screen.getByLabelText('C: back')).toBeTruthy();
    expect(screen.getByText(/A Mote is gathering/i)).toBeTruthy();
  });

  it('reveals a credits card after seven taps on the brand (a hidden egg)', () => {
    useGame.setState({ creature: null, screen: 'home' });
    const { container } = render(<Device />);
    const brand = container.querySelector('.device-brand') as HTMLElement;
    expect(container.querySelector('.credits')).toBeNull();
    for (let i = 0; i < 6; i++) fireEvent.click(brand);
    expect(container.querySelector('.credits')).toBeNull(); // not yet
    fireEvent.click(brand); // the seventh
    expect(container.querySelector('.credits')).toBeTruthy();
  });
});

describe('the keys are the three buttons, and nothing more', () => {
  function setup() {
    const confirm = vi.fn();
    const next = vi.fn();
    const back = vi.fn();
    useGame.setState({ creature: null, screen: 'feed', confirm, next, back });
    render(<Device />);
    return { confirm, next, back };
  }

  it('A, B and C work from anywhere on the page', () => {
    const { confirm, next, back } = setup();
    for (const key of ['a', 'b', 'c']) fireEvent.keyDown(document.body, { key });
    expect([next, confirm, back].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('typing a friend’s email never feeds, plays or navigates', () => {
    const { confirm, next, back } = setup();
    fireEvent.click(screen.getByLabelText('Entrust this amabo to a friend'));
    const input = screen.getByLabelText('Recipient email');
    for (const key of [...'abc@b.co', 'Enter', ' ']) fireEvent.keyDown(input, { key });
    expect([next, confirm, back].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('Enter on a focused button is one press, and a held key is one act', () => {
    const { confirm } = setup();
    fireEvent.keyDown(screen.getByLabelText('A: next screen'), { key: 'Enter' });
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'b' });
    fireEvent.keyDown(document.body, { key: 'b', repeat: true });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('leaves shortcuts and open dialogs alone', () => {
    const { confirm, back } = setup();
    fireEvent.keyDown(document.body, { key: 'c', metaKey: true });
    const brand = document.querySelector('.device-brand') as HTMLElement;
    for (let i = 0; i < 7; i++) fireEvent.click(brand);
    fireEvent.keyDown(document.body, { key: 'b' });
    expect(back).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});
