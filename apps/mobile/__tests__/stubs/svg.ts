// react-native-svg stub for unit tests. Each primitive is a thin host node.
import React from 'react';

export default function Svg(props: {
  children?: React.ReactNode;
  [k: string]: unknown;
}): React.ReactElement {
  return React.createElement('Svg', props, props.children);
}
export function Rect(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Rect', props);
}
export function Circle(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Circle', props);
}
export function Path(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Path', props);
}
export function Line(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Line', props);
}
export function Polyline(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Polyline', props);
}
export function Defs(props: { children?: React.ReactNode }): React.ReactElement {
  return React.createElement('Defs', props, props.children);
}
export function LinearGradient(props: {
  children?: React.ReactNode;
  [k: string]: unknown;
}): React.ReactElement {
  return React.createElement('LinearGradient', props, props.children);
}
export function Stop(props: Record<string, unknown>): React.ReactElement {
  return React.createElement('Stop', props);
}
