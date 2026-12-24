import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderRN, findHost, byTestId } from './testUtils/render';
import { RootFrame, StatusBarStrip } from '../src/components/RootFrame';
import { useFootColor, useStatusBarTone } from '../src/lib/statusBarTone';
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

describe('RootFrame', () => {
  it('carries the colour of a page that reaches the bottom on behind the navigation bar', () => {
    const color = () =>
      (
        findHost(
          renderRN(<RootFrame background="white">{null}</RootFrame>).root,
          byTestId('root-frame'),
        ).props.style as { backgroundColor: string }
      ).backgroundColor;
    expect(color()).toBe('white');
    useFootColor.setState({ color: 'rgb(1, 2, 3)' });
    expect(color()).toBe('rgb(1, 2, 3)');
    useFootColor.setState({ color: null });
  });
});
