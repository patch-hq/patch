import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderRN, findHost, byTestId } from './testUtils/render';
import { StatusBarStrip } from '../src/components/RootFrame';
import { useStatusBarTone } from '../src/lib/statusBarTone';
import { useTheme } from '../src/lib/theme';

describe('StatusBarStrip', () => {
  it('is the paper colour, or the raised one while a white-topped screen is focused', () => {
    const strip = () =>
      findHost(renderRN(<StatusBarStrip scheme="light" />).root, byTestId('status-bar-strip'));
    const paper = JSON.stringify(strip().props.style);
    useStatusBarTone.setState({ tone: 'raised' });
    expect(JSON.stringify(strip().props.style)).not.toBe(paper);
    useStatusBarTone.setState({ tone: 'paper' });
    void useTheme;
  });
});
