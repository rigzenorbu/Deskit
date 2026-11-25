/**
 * More → Questions → Choose questions for a village: turn each question on or off for one
 * village, a whole part of the survey at once ("All" / "None"), and copy the choice to every
 * village in the district. Supervisors see only the villages assigned to them. Phones get the
 * change the next time they connect.
 */
import React, { useMemo, useState } from 'react';
import { Switch, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { ALWAYS_ASKED, DIMENSIONS, DIMENSION_MIN_QUESTIONS, DIM_ITEMS, SECTIONS, isArchived, isBuiltIn, questionNo } from '@dyeskit/core';
import { DIM_COLORS, FONT, SPACE, districtColor, useTheme } from '@/theme';
import { questionVillages, useAuth, useMeta, type VillageMeta } from '@/lib/auth';
import { api } from '@/lib/api';
import { districtName } from '@/lib/format';
import { Badge, Button, Card, Empty, Row, Screen, SectionTitle, Sheet, Text, toast } from '@/components/ui';
import { TopBar } from '@/components/TopBar';
import { VillagePicker } from '@/components/pickers';

export default function VillageQuestions() {
  const meta = useMeta();
  const { refresh } = useAuth();
  const { c } = useTheme();
  const [village, setVillage] = useState<VillageMeta | null>(null);
  const [picking, setPicking] = useState(false);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);

  const savedOff = useMemo(() => new Set(village ? meta.questionConfig?.off[village.id] ?? [] : []), [village, meta.questionConfig]);
  // questions that can be turned off: not archived, not always asked
  const sections = SECTIONS.map(s => ({ ...s, items: s.items.filter(i => !isArchived(i.id)) })).filter(s => s.items.length);
  const toggleable = sections.flatMap(s => s.items).filter(i => !ALWAYS_ASKED.has(i.id));
  const changed = toggleable.filter(i => off.has(i.id) !== savedOff.has(i.id));
  const asked = sections.flatMap(s => s.items).filter(i => !off.has(i.id)).length;
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  // a dimension needs at least 2 of its questions asked to be scored
  const thin = DIMENSIONS.filter(d => DIM_ITEMS[d.id].filter(i => !off.has(i.id)).length < DIMENSION_MIN_QUESTIONS);
  const scope = questionVillages(meta);
  // the district's villages this person may change (all of them for admins)
  const district = village ? meta.villages.filter(v => v.district === village.district && (!scope || scope.includes(v.id))) : [];
  const districtLabel = village ? `${scope ? 'my villages in ' : ''}${districtName(village.district)}` : '';

  const choose = (v: VillageMeta | null) => {
    setPicking(false);
    if (!v) return;
    setVillage(v);
    setOff(new Set(meta.questionConfig?.off[v.id] ?? []));
  };
  const flip = (id: string, ask: boolean) => setOff(prev => { const n = new Set(prev); if (ask) n.delete(id); else n.add(id); return n; });
  const setAll = (ids: string[], ask: boolean) => setOff(prev => { const n = new Set(prev); for (const id of ids) if (ask) n.delete(id); else n.add(id); return n; });

  const send = async (villageIds: number[], items: Record<string, boolean>, label: string) => {
    setSaving(true);
    try {
      const r = await api<{ rescored: number }>('/api/question-settings', { method: 'PATCH', body: { villageIds, items } });
      await refresh();
      toast(`${label}${r.rescored ? ` · ${r.rescored} surveys rescored` : ''}`);
    } catch (e: any) { toast(e.message, 'error'); } finally { setSaving(false); }
  };
  const save = () => send([village!.id], Object.fromEntries(changed.map(i => [i.id, !off.has(i.id)])), `Saved for ${village!.name}`);
  const copy = async () => {
    await send(district.map(v => v.id), Object.fromEntries(toggleable.map(i => [i.id, !off.has(i.id)])), `Same questions in all ${district.length} villages of ${districtLabel}`);
    setCopyOpen(false);
  };

  if (!meta.rights.manageVillages) return <View style={{ flex: 1, backgroundColor: c.bg }}><TopBar title="Questions for a village" /><Screen><Text>Only admins and supervisors can change the questions.</Text></Screen></View>;
  if (scope && !scope.length) return <View style={{ flex: 1, backgroundColor: c.bg }}><TopBar title="Questions for a village" /><Screen><Empty icon="map-pin" title="No villages assigned to you yet" sub="Supervisors choose the questions for the villages assigned to them. Ask an admin to assign your villages in Users & approvals." /></Screen></View>;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <TopBar title="Questions for a village" sub={village ? `${village.name} · ${asked} of ${total} asked` : 'Choose which questions each village asks'} />
      <Screen>
        <Card onPress={() => setPicking(true)}>
          <Row>
            <Feather name="map-pin" size={18} color={village ? districtColor(village.district) : c.ink3} />
            <View style={{ flex: 1 }}>
              <Text v="h3">{village ? village.name : 'Choose a village'}</Text>
              <Text v="caption" muted>{village ? `${districtName(village.district)} · ${village.code}` : scope ? `Your ${scope.length} village${scope.length === 1 ? '' : 's'} can each leave out questions they do not need` : 'Each village can leave out questions it does not need'}</Text>
            </View>
            <Text v="small" color={c.brand} style={{ fontFamily: FONT.bold }}>{village ? 'Change' : 'Choose'}</Text>
          </Row>
        </Card>

        {!village ? (
          <Empty icon="toggle-right" title="Pick a village to start" sub="Turn questions on or off one by one, or a whole part at once. Questions needed for household codes and filters are always asked." />
        ) : (
          <>
            <Card tone={c.brandSoft} style={{ marginTop: SPACE.md }}>
              <Text v="small">A question turned off is not asked in {village.name} and does not count against its scores. Surveys that already answered it keep their answers. Scores of villages that ask different questions are less directly comparable.</Text>
            </Card>
            {thin.length ? (
              <Card style={{ marginTop: SPACE.md, borderLeftWidth: 4, borderLeftColor: c.warning }}>
                <Text v="small">{thin.map(d => d.name).join(', ')}: fewer than {DIMENSION_MIN_QUESTIONS} scored questions asked, so {thin.length === 1 ? 'this dimension' : 'these dimensions'} cannot be scored in {village.name}. A household needs 5 of 7 dimensions for a score.</Text>
              </Card>
            ) : null}
            {sections.map(sec => {
              const ids = sec.items.filter(i => !ALWAYS_ASKED.has(i.id)).map(i => i.id);
              const on = sec.items.filter(i => !off.has(i.id)).length;
              return (
                <View key={sec.id}>
                  <SectionTitle title={`${sec.id}. ${sec.title}`} sub={`${on} of ${sec.items.length} asked`}
                    right={ids.length ? <Row gap={6}>
                      <Button title="All" small kind={ids.every(id => !off.has(id)) ? 'secondary' : 'ghost'} onPress={() => setAll(ids, true)} />
                      <Button title="None" small kind={ids.every(id => off.has(id)) ? 'secondary' : 'ghost'} onPress={() => setAll(ids, false)} />
                    </Row> : undefined} />
                  <Card style={{ gap: 2 }}>
                    {sec.items.map(it => {
                      const locked = ALWAYS_ASKED.has(it.id);
                      const ask = !off.has(it.id);
                      return (
                        <Row key={it.id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.line, opacity: ask ? 1 : 0.6 }}>
                          <Text v="caption" faint style={{ width: 36, fontFamily: FONT.bold }}>{questionNo(it.id)}</Text>
                          <View style={{ flex: 1 }}>
                            <Text v="small">{it.q}</Text>
                            <Row gap={6} wrap style={{ marginTop: 3 }}>
                              {it.dim ? <Badge label={DIMENSIONS.find(d => d.id === it.dim)!.short} color={DIM_COLORS[it.dim]} /> : null}
                              {!isBuiltIn(it.id) ? <Badge label="added" color={c.lake} /> : null}
                              {off.has(it.id) !== savedOff.has(it.id) ? <Badge label="changed" color={c.warning} /> : null}
                            </Row>
                          </View>
                          {locked ? <Feather name="lock" size={16} color={c.ink3} style={{ marginHorizontal: 12 }} />
                            : <Switch value={ask} onValueChange={v => flip(it.id, v)} trackColor={{ true: c.brand, false: c.line }} />}
                        </Row>
                      );
                    })}
                  </Card>
                </View>
              );
            })}
            <View style={{ height: 90 }} />
          </>
        )}
      </Screen>
      {village ? (
        <View style={{ padding: SPACE.lg, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg, gap: 8 }}>
          <Row gap={10} style={{ maxWidth: 760, width: '100%', alignSelf: 'center' }}>
            <Button title={changed.length ? `Save ${changed.length} change${changed.length === 1 ? '' : 's'}` : 'No changes'} icon="check" loading={saving}
              disabled={!changed.length} onPress={save} style={{ flex: 2 }} />
            {district.length > 1 ? <Button title={`Use in all of ${districtLabel}`} icon="copy" kind="ghost" small onPress={() => setCopyOpen(true)} style={{ flex: 1 }} /> : null}
          </Row>
        </View>
      ) : null}
      <VillagePicker visible={picking} onClose={() => setPicking(false)} onPick={choose} onlyIds={scope} title="Questions for which village?" />
      <Sheet visible={copyOpen} onClose={() => setCopyOpen(false)} title={`Same questions in all of ${districtLabel}?`}
        footer={<Button title={`Apply to ${district.length} villages`} icon="copy" loading={saving} onPress={copy} />}>
        <Text v="body">Every village in {districtLabel} ({district.length}) will ask exactly the questions turned on here ({asked} of {total}). Their own settings are replaced.</Text>
      </Sheet>
    </View>
  );
}