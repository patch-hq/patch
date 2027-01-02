// Shared building blocks for the Settings pages (design/settings-redesign):
// a page is groups of small uppercase labels over rounded bordered cards, and a
// card is rows — a title (and an optional small subtitle) on the left, the
// control on the right. Every page composes these so a control reads the same
// wherever it appears — one button shape, one row, one field, one error line.

import { usePreferencesStore, useRetryView, waitWords } from '@patch/client';
import type { LoadView, SettingsResponse } from '@patch/client';
import React from 'react';
import { Pressable, Switch, Text, TextInput, View, type ViewInstance } from 'react-native';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { Separator, separated } from '../ui/Group';
import { Row } from '../ui/Row';
import { Spinner } from '../ui/Spinner';

/**
 * `primary` is the filled accent (one per page, the page's main action);
 * `quiet` the ordinary bordered button; `danger` red text with no border;
 * `ghost` a borderless muted one (the ⋯ on a row).
 */
type ButtonVariant = 'primary' | 'danger' | 'end' | 'quiet' | 'ghost';

export function SettingsButton({
  ref,
  label,
  onPress,
  testID,
  variant = 'primary',
  disabled = false,
  accessibilityLabel,
}: {
  ref?: React.Ref<ViewInstance>;
  label: string;
  onPress: () => void;
  testID?: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  accessibilityLabel?: string;
}): React.ReactElement {
  const colors = useTheme();
  const filled = { primary: colors.leaf, end: colors.red, danger: null, quiet: null, ghost: null }[
    variant
  ];
  const bg = filled ?? 'transparent';
  const border = variant === 'quiet' ? colors.divider : bg;
  const fg =
    filled !== null
      ? colors.onAccent
      : variant === 'danger'
        ? colors.red
        : variant === 'ghost'
          ? colors.ink3
          : colors.ink2;
  return (
    <Pressable
      ref={ref}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor: pressed && filled === null ? colors.bgSoft : bg,
        borderWidth: 1,
        borderColor: border,
        paddingVertical: space.xs + 2,
        paddingHorizontal: space.md,
        borderRadius: radii.sm + 2,
        alignSelf: 'flex-start',
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Text style={{ ...typography.label, fontSize: 14, color: fg }}>{label}</Text>
    </Pressable>
  );
}

/** A row of buttons, wrapped, with a gap. */
export function ButtonRow({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm }}>
      {children}
    </View>
  );
}

/** The small uppercase label over a group's card (and over the list's groups). */
export function GroupLabel({
  children,
  testID,
}: {
  children: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      accessibilityRole="header"
      style={{
        fontFamily: fonts.bodyBold,
        fontSize: textMin,
        lineHeight: 18,
        letterSpacing: 0.8,
        textTransform: 'uppercase',
        color: colors.ink3,
        marginBottom: space.sm,
        marginLeft: 2,
      }}
    >
      {children}
    </Text>
  );
}

/** A green (online) or grey (offline) presence dot. */
export function Dot({ on, testID }: { on: boolean; testID?: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID={testID}
      style={{
        width: 8,
        height: 8,
        borderRadius: radii.pill,
        backgroundColor: on ? colors.leaf : colors.inkFaint,
      }}
    />
  );
}

/** A picker and its button (Refresh) on one line, under a stacked Row's title. */
export function PickerLine({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>{children}</View>
  );
}

/** The › at the end of a row that opens a page. */
export function Chevron(): React.ReactElement {
  const colors = useTheme();
  return <Text style={{ ...typography.body, color: colors.inkFaint }}>›</Text>;
}

/**
 * A row that opens: its title and a short summary of what is inside, with the
 * rows themselves underneath once opened. For the things most people never
 * change, so the page stays short (design/voice-settings-redesign).
 */
export function Disclosure({
  title,
  summary,
  testID,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: string;
  testID: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const [open, setOpen] = React.useState(defaultOpen);
  const colors = useTheme();
  return (
    <>
      <Row
        title={title}
        testID={testID}
        accessibilityLabel={title}
        onPress={() => setOpen(!open)}
        right={
          // One line: the summary and the chevron sit side by side, never wrapped onto two.
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            {summary !== undefined && summary !== '' ? (
              <RowValue testID={`${testID}-summary`}>{summary}</RowValue>
            ) : null}
            <Text style={{ ...typography.body, color: colors.inkFaint }}>{open ? '⌄' : '›'}</Text>
          </View>
        }
      />
      {open ? (
        <View testID={`${testID}-kids`}>
          <Separator />
          {separated(children)}
        </View>
      ) : null}
    </>
  );
}

/** The value a row states on its right (`Always on`, a time, a version). */
export function RowValue({
  children,
  testID,
}: {
  children: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      numberOfLines={1}
      style={{ ...typography.secondary, color: colors.ink3, flexShrink: 1 }}
    >
      {children}
    </Text>
  );
}

/**
 * A labelled value that shows a loading affordance until its value resolves —
 * never a bare "—". A genuinely-unavailable value renders "Unavailable".
 */
export function ValueRow({
  label,
  value,
  loading = false,
  testID,
  subtitle,
}: {
  label: string;
  value: string | null | undefined;
  loading?: boolean;
  testID?: string;
  subtitle?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Row
      title={label}
      subtitle={subtitle}
      right={
        loading && (value === undefined || value === null) ? (
          <Spinner color={colors.ink3} />
        ) : (
          <RowValue testID={testID}>
            {value != null && value.length > 0 ? value : 'Unavailable'}
          </RowValue>
        )
      }
    />
  );
}

/** A named on/off setting, as a row with a switch. */
export function ToggleSwitch({
  label,
  value,
  onChange,
  testID,
  disabled = false,
}: {
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  testID: string;
  disabled?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Switch
      testID={testID}
      accessibilityLabel={label}
      value={value}
      disabled={disabled}
      onValueChange={onChange}
      trackColor={{ false: colors.divider, true: colors.leafSoft }}
      thumbColor={value ? colors.leaf : colors.ink3}
    />
  );
}

export function ToggleRow({
  label,
  subtitle,
  ...switchProps
}: {
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  testID: string;
  disabled?: boolean;
  subtitle?: string;
}): React.ReactElement {
  return (
    <Row
      title={label}
      subtitle={subtitle}
      right={<ToggleSwitch label={label} {...switchProps} />}
    />
  );
}

/**
 * The one bordered text field every page uses. `code` sets it in the mono
 * face — for input that IS code (a JSON document), never for names or paths.
 */
export function Field(
  props: React.ComponentProps<typeof TextInput> & { code?: boolean; multiline?: boolean },
): React.ReactElement {
  const colors = useTheme();
  const { code, style, ...rest } = props;
  return (
    <TextInput
      placeholderTextColor={colors.ink3}
      autoCapitalize="none"
      autoCorrect={false}
      {...rest}
      style={[
        {
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.sm + 2,
          paddingHorizontal: space.md,
          paddingVertical: space.xs + 2,
          color: colors.ink,
          backgroundColor: colors.paper,
          fontFamily: fonts.body,
          fontSize: 15,
          ...(code ? typography.code : {}),
        },
        style,
      ]}
    />
  );
}

/** A label above a field or control, inside a row's inline form. */
export function FieldLabel({ children }: { children: React.ReactNode }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        ...typography.meta,
        color: colors.ink3,
        marginTop: space.sm,
        marginBottom: space.xs,
      }}
    >
      {children}
    </Text>
  );
}

/** Secondary, muted text — a state line, never an explainer. */
export function Muted({
  children,
  testID,
}: {
  children: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text testID={testID} style={{ ...typography.meta, color: colors.ink3 }}>
      {children}
    </Text>
  );
}

/** A failure, said in the error colour, with an optional Retry. */
export function ErrorLine({
  message,
  testID,
  onRetry,
}: {
  message: string;
  testID?: string;
  onRetry?: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ marginVertical: space.xs }}>
      <Text testID={testID} accessibilityRole="alert" style={{ color: colors.red }}>
        {message}
      </Text>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry"
          onPress={onRetry}
          style={{ marginTop: space.xs, alignSelf: 'flex-start' }}
        >
          <Text style={{ ...typography.label, color: colors.leaf }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * What a settings row says for what it has never loaded, from `loadView`'s `view`: waiting for the link (it
 * fills in by itself), loading, slow (with Retry) or refused (`failed` says why, with Retry).
 */
export function LoadLine({
  view,
  failed,
  onRetry,
  testID,
}: {
  view: LoadView;
  /** The refusal, in words; shown for `failed`. */
  failed: string;
  onRetry: () => void;
  testID?: string;
}): React.ReactElement {
  if (view === 'shown') return <></>;
  if (view === 'failed') return <ErrorLine testID={testID} message={failed} onRetry={onRetry} />;
  if (view === 'slow')
    return <ErrorLine testID={testID} message="Still loading" onRetry={onRetry} />;
  return <Muted testID={testID}>{waitWords(view)}</Muted>;
}

/** A single choice from a short list, as wrapping pills. */
export function Chips<T extends string>({
  options,
  selected,
  onSelect,
  testIDPrefix,
  labelPrefix,
  labelOf = (o) => o,
  hintOf,
  badgeOf,
  dangerOf,
  disabled = false,
}: {
  /** What a chip reads as; the value itself when omitted. */
  labelOf?: (value: T) => string;
  /** What a chip does, said as its accessibility hint and under the row for the chosen one. */
  hintOf?: (value: T) => string;
  /** A small mark drawn after a chip's label (e.g. the Live mark), or null. */
  badgeOf?: (value: T) => React.ReactElement | null;
  /** A value that is dangerous to be on: its chip is red while chosen. */
  dangerOf?: (value: T) => boolean;
  options: readonly T[];
  /** Undefined: nothing chosen yet. */
  selected: T | undefined;
  onSelect: (value: T) => void;
  testIDPrefix: string;
  labelPrefix: string;
  disabled?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
      {options.map((o) => {
        const on = o === selected;
        const danger = on && dangerOf?.(o) === true;
        return (
          <Pressable
            key={o}
            testID={`${testIDPrefix}-${o}`}
            accessibilityRole="button"
            accessibilityLabel={`${labelPrefix} ${labelOf(o)}`}
            accessibilityHint={hintOf?.(o)}
            accessibilityState={{ selected: on, disabled }}
            disabled={disabled}
            onPress={() => onSelect(o)}
            style={{
              paddingHorizontal: space.md - 2,
              paddingVertical: 3,
              borderRadius: radii.pill,
              borderWidth: 1,
              borderColor: danger ? colors.red : on ? colors.leaf : colors.divider,
              backgroundColor: on && !danger ? colors.accentTint : 'transparent',
              opacity: disabled ? 0.5 : 1,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Text
              style={{
                ...typography.meta,
                fontFamily: on ? fonts.bodyMedium : fonts.body,
                color: danger ? colors.red : on ? colors.leafSoft : colors.ink3,
              }}
            >
              {labelOf(o)}
            </Text>
            {badgeOf?.(o) ?? null}
          </Pressable>
        );
      })}
      {hintOf && selected !== undefined ? (
        <Text
          testID={`${testIDPrefix}-hint`}
          style={{ ...typography.meta, color: colors.ink3, width: '100%' }}
        >
          {hintOf(selected)}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Draws its children from the `/api/settings` payload once it has loaded; until
 * then a spinner, and on a failed load the failure itself with a Retry. Never a
 * stand-in set of values presented as the account's (NO FALLBACK).
 */
export function WithSettings({
  testID,
  children,
}: {
  testID: string;
  children: (data: SettingsResponse) => React.ReactNode;
}): React.ReactElement {
  const preferences = usePreferencesStore((s) => s.preferences);
  const shared = usePreferencesStore((s) => s.shared);
  const details = usePreferencesStore((s) => s.details);
  const error = usePreferencesStore((s) => s.error);
  const { view, retry } = useRetryView(
    { hasValue: Boolean(details && preferences), pending: error === null, error },
    usePreferencesStore.getState().retry,
  );
  if (details && preferences)
    return <>{children({ ...details, preferences, ...(shared ? { shared } : {}) })}</>;
  return (
    <View style={{ padding: space.md }}>
      <LoadLine
        view={view}
        testID={view === 'failed' ? `${testID}-error` : `${testID}-loading`}
        failed={`Couldn’t load settings: ${error}`}
        onRetry={retry}
      />
    </View>
  );
}
