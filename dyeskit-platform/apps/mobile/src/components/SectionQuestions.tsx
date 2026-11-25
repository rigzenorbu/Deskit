/**
 * Inside a survey part, for admins and the village's supervisor: turn this part's questions on or
 * off for the survey's village. The same setting as More → Questions → Choose questions for a
 * village, so every survey in the village (and its scores) follows.
 */
import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { ALWAYS_ASKED, DIMENSIONS, isArchived, isBuiltIn, questionNo, type Section } from '@dyeskit/core';
import { DIM_COLORS, FONT, useTheme } from '@/theme';
import { useAuth, useMeta, type VillageMeta } from '@/lib/auth';
import { api } from '@/lib/api';
import { Badge, Button, Row, Sheet, Text, toast } from '@/components/ui';

export function SectionQuestions({ section, village, onClose }: { section: Section; village: VillageMeta; onClose: () => void }) {
  const meta = useMeta();
  const { refresh } = useAuth();
  const { c } = useTheme();
  const saved = new Set(meta.questionConfig?.off[village.id] ?? []);
  const items = section.items.filter(i => !isArchived(i.id));
  const [off, setOff] = useState<Set<string>>(() => new Set(items.filter(i => saved.has(i.id)).map(i => i.id)));
  const [saving, setSaving] = useState(false);
  const ids = items.filter(i => !ALWAYS_ASKED.has(i.id)).map(i => i.id);
  const changed = ids.filter(id => off.has(id) !== saved.has(id));
  const setAll = (list: string[], ask: boolean) => setOff(prev => { const n = new Set(prev); for (const id of list) if (ask) n.delete(id); else n.add(id); return n; });

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ rescored: number }>('/api/question-settings', {
        method: 'PATCH', body: { villageIds: [village.id], items: Object.fromEntries(changed.map(id => [id, !off.has(id)])) },
      });
      await refresh();
      toast(`Saved for every survey in ${village.name}${r.rescored ? ` · ${r.rescored} rescored` : ''}`);
      onClose();
    } catch (e: any) {
      toast(e?.offline ? 'No connection — questions can be changed when online' : e.message, 'error');
    } finally { setSaving(false); }
  };

  return (
    <Sheet visible onClose={onClose} title={`${section.short}: questions in ${village.name}`}
      footer={<Button title={changed.length ? `Save ${changed.length} change${changed.length === 1 ? '' : 's'}` : 'No changes'} icon="check"
        loading={saving} disabled={!changed.length} onPress={save} />}>
      <Text v="small" muted>Applies to every survey in {village.name}, not just this one. A question turned off is not asked and does not count against the village’s scores; answers already given are kept.</Text>
      {ids.length ? (
        <Row gap={6} style={{ marginTop: 10 }}>
          <Button title="All" small kind={ids.every(id => !off.has(id)) ? 'secondary' : 'ghost'} onPress={() => setAll(ids, true)} />
          <Button title="None" small kind={ids.every(id => off.has(id)) ? 'secondary' : 'ghost'} onPress={() => setAll(ids, false)} />
        </Row>
      ) : null}
      <View style={{ marginTop: 6 }}>
        {items.map(it => {
          const locked = ALWAYS_ASKED.has(it.id);
          const ask = !off.has(it.id);
          return (
            <Row key={it.id} style={{ paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: c.line, opacity: ask ? 1 : 0.6 }}>
              <Text v="caption" faint style={{ width: 36, fontFamily: FONT.bold }}>{questionNo(it.id)}</Text>
              <View style={{ flex: 1 }}>
                <Text v="small">{it.q}</Text>
                <Row gap={6} wrap style={{ marginTop: 3 }}>
                  {it.dim ? <Badge label={DIMENSIONS.find(d => d.id === it.dim)!.short} color={DIM_COLORS[it.dim]} /> : null}
                  {!isBuiltIn(it.id) ? <Badge label="added" color={c.lake} /> : null}
                  {off.has(it.id) !== saved.has(it.id) ? <Badge label="changed" color={c.warning} /> : null}
                </Row>
              </View>
              {locked ? <Feather name="lock" size={16} color={c.ink3} style={{ marginHorizontal: 12 }} />
                : <Switch value={ask} onValueChange={v => setAll([it.id], v)} trackColor={{ true: c.brand, false: c.line }} />}
            </Row>
          );
        })}
      </View>
    </Sheet>
  );
}
