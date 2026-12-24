// A webhook's request log on the phone: newest first, a filter box that narrows it as you type,
// and a row that opens to the whole request as JSON (spec/08 § Request log; design phone-requests).

import React from 'react';
import { Inbox } from 'lucide-react-native';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { WebhookRequest } from '@patch/wire/jobs';
import { useLink, useLoadView, useScreenLoad } from '@patch/client';
import { api } from '../../api/rest';
import { NotLoaded } from '../NotLoaded';
import { count, oneLine, prettyBody, whenLabel } from '../../lib/webhooks';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { EmptyState } from '../EmptyState';

const PAGE = 20;
const DEBOUNCE_MS = 300;

function Woke({ reached }: { reached: WebhookRequest['reached'] }): React.ReactElement | null {
  const colors = useTheme();
  if (reached.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
      {reached.map((r) => (
        <Text
          key={r.jobId}
          testID="wh-reached"
          style={{
            fontFamily: fonts.body,
            fontSize: textMin,
            color: colors.ink2,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.pill,
            paddingHorizontal: 9,
            overflow: 'hidden',
          }}
        >
          {`Woke ${r.name ?? r.jobId}`}
        </Text>
      ))}
    </View>
  );
}

function Detail({ id }: { id: string }): React.ReactElement {
  const colors = useTheme();
  const load = useScreenLoad(id, () => api.webhookRequest(id));
  const request = load.value;
  if (request === undefined) {
    return (
      <NotLoaded
        view={load.view}
        error={load.view === 'failed' ? load.error : null}
        onRetry={() => void load.retry()}
      />
    );
  }
  const text = prettyBody(request.body);
  return (
    <View testID="wh-request-detail" style={{ padding: space.md, gap: space.sm }}>
      <Text selectable testID="wh-request-json" style={{ ...typography.code, color: colors.ink2 }}>
        {text}
      </Text>
      {request.outcome === 'rejected' ? (
        <Text testID="wh-rejected" style={{ color: colors.red, fontSize: textMin }}>
          {`Turned away${request.rejected ? `: ${request.rejected.code}` : ''}`}
        </Text>
      ) : null}
      <Pressable
        testID="wh-request-copy"
        accessibilityRole="button"
        onPress={() => void Clipboard.setStringAsync(text)}
      >
        <Text style={{ color: colors.leaf, fontFamily: fonts.bodyMedium, fontSize: textMin + 1 }}>
          Copy request
        </Text>
      </Pressable>
    </View>
  );
}

export function RequestsTab({ address }: { address: string }): React.ReactElement {
  const colors = useTheme();
  const [text, setText] = React.useState('');
  const [filter, setFilter] = React.useState('');
  const [requests, setRequests] = React.useState<WebhookRequest[] | null>(null);
  const [total, setTotal] = React.useState<number | undefined>();
  const [all, setAll] = React.useState<number | undefined>();
  const [next, setNext] = React.useState<string | undefined>();
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  // The link coming back asks the list again, so a list that waited fills in by itself.
  const linkUp = useLink() === 'up';
  const [openId, setOpenId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const t = setTimeout(() => setFilter(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  React.useEffect(() => {
    let live = true;
    void api
      .webhookRequests({ address }, { limit: PAGE, ...(filter ? { filter } : {}) })
      .then((p) => {
        if (!live) return;
        setRequests(p.requests);
        setTotal(p.total);
        setNext(p.nextCursor);
        setError(null);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [address, filter, attempt, linkUp]);

  React.useEffect(() => {
    if (filter === '') {
      setAll(undefined);
      return;
    }
    let live = true;
    void api
      .webhookRequests({ address }, { limit: 1 })
      .then((p) => {
        if (live) setAll(p.total);
      })
      .catch(() => {
        // The count beside the filter is a courtesy: the list above says what failed.
      });
    return () => {
      live = false;
    };
  }, [address, filter]);

  const view = useLoadView({ hasValue: requests !== null, pending: error === null, error });

  const more = (): void => {
    if (next === undefined) return;
    void api
      .webhookRequests({ address }, { limit: PAGE, cursor: next, ...(filter ? { filter } : {}) })
      .then((p) => {
        setRequests((r) => [...(r ?? []), ...p.requests]);
        setNext(p.nextCursor);
      })
      .catch((e: Error) => setError(e.message));
  };

  return (
    <View style={{ gap: space.md }}>
      <View>
        <TextInput
          testID="wh-filter"
          value={text}
          onChangeText={setText}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Test a filter"
          placeholder={'payload.app = "Royal Mail"'}
          placeholderTextColor={colors.ink3}
          style={{
            ...typography.code,
            color: colors.ink,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.radius,
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
          }}
        />
        {filter !== '' && error === null && total !== undefined && all !== undefined ? (
          <Text testID="wh-filter-count" style={{ color: colors.ink3, marginTop: 4 }}>
            {`${count(total)} of ${count(all)}`}
          </Text>
        ) : null}
        {error !== null && requests !== null ? (
          <Text testID="wh-filter-error" style={{ color: colors.red, marginTop: 4 }}>
            {error}
          </Text>
        ) : null}
      </View>
      {requests === null ? (
        <NotLoaded
          view={view}
          error={view === 'failed' ? error : null}
          onRetry={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}
        />
      ) : requests.length === 0 ? (
        <EmptyState
          testID="wh-no-requests"
          icon={Inbox}
          title={filter ? 'No requests match' : 'No requests yet'}
        />
      ) : (
        <ScrollView
          scrollEnabled={false}
          testID="wh-requests"
          style={{
            flexGrow: 0,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.lineSoft,
            borderRadius: radii.lg - 4,
          }}
        >
          {requests.map((r, i) => (
            <View
              key={r.id}
              style={{ borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.lineSoft }}
            >
              <Pressable
                testID="wh-request-row"
                accessibilityRole="button"
                accessibilityState={{ expanded: openId === r.id }}
                onPress={() => setOpenId(openId === r.id ? null : r.id)}
                style={{ paddingHorizontal: space.lg - 2, paddingVertical: 11 }}
              >
                <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                  <Text
                    numberOfLines={1}
                    style={{ ...typography.code, flex: 1, color: colors.ink2 }}
                  >
                    {oneLine(r.body) || r.method}
                  </Text>
                  <Text style={{ fontSize: textMin, color: colors.ink3 }}>{whenLabel(r.at)}</Text>
                </View>
                {r.outcome === 'rejected' ? (
                  <Text style={{ color: colors.red, fontSize: textMin, marginTop: 6 }}>
                    Turned away
                  </Text>
                ) : null}
                <Woke reached={r.reached} />
              </Pressable>
              {openId === r.id ? <Detail id={r.id} /> : null}
            </View>
          ))}
          {next !== undefined ? (
            <Pressable testID="wh-more" onPress={more} style={{ padding: space.md }}>
              <Text style={{ color: colors.leaf, textAlign: 'center' }}>Show more</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}
