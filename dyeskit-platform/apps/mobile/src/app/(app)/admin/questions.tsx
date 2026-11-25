/**
 * More → Questions: every question in the survey, part by part. Admins add questions here (asked
 * in every village, or only some) and change or remove any added question. Supervisors add
 * questions for the villages assigned to them, and change or remove the ones they added.
 * Opened from a survey ("Add a question here") with ?add=<part>&village=<id>: the editor starts
 * in that part, asked in that village, and goes back to the survey when saved.
 * Built-in questions are fixed; they can only be turned on or off for villages
 * (More → Questions → Choose questions for a village).
 */
import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import {
  CUSTOM_TYPES, DIMENSIONS, SECTIONS, SECTION_DIM, isArchived, isBuiltIn, questionNo,
  type CustomQuestion, type CustomType, type DimensionId,
} from '@dyeskit/core';
import { DIM_COLORS, FONT, useTheme } from '@/theme';
import { canChangeQuestions, questionVillages, useAuth, useMeta } from '@/lib/auth';
import { api } from '@/lib/api';
import { Badge, Button, Card, Chip, ErrorBox, IconButton, Input, Loading, Row, Screen, SectionTitle, Sheet, Text, toast } from '@/components/ui';
import { TopBar } from '@/components/TopBar';

interface QuestionsData {
  custom: CustomQuestion[]; off: Record<string, string[]>; answered: Record<string, number>; alwaysAsked: string[];
  /** what this person may change: villages (null = every village) and added questions */
  villages: number[] | null; editable: string[];
}
/** where a new question is asked: every village, all of a supervisor's villages, villages picked next, or one village */
type Where = 'all' | 'mine' | 'choose' | 'here';
interface DraftOption { v?: string; label: string; points: string; neutral?: boolean }
interface Draft {
  id?: string; section: string; q: string; help: string; type: CustomType; unit: string;
  options: DraftOption[]; scored: boolean; dim: DimensionId; dk: boolean; where: Where; archived: boolean;
}

const YES_NO: DraftOption[] = [{ label: 'Yes', points: '100' }, { label: 'No', points: '0' }];
const AGREE: DraftOption[] = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'].map((label, i) => ({ label, points: String(i * 25) }));

const emptyDraft = (section = 'A', where: Where = 'all'): Draft => ({
  section, q: '', help: '', type: 'single', unit: '', options: YES_NO.map(o => ({ ...o })), scored: false,
  dim: SECTION_DIM[section] ?? 'phy', dk: false, where, archived: false,
});
const draftOf = (c: CustomQuestion): Draft => ({
  id: c.id, section: c.section, q: c.q, help: c.help ?? '', type: c.type, unit: c.unit ?? '',
  options: (c.options ?? []).filter(o => !o.neutral).map(o => ({ v: o.v, label: o.label, points: o.points === undefined ? '' : String(o.points) })),
  scored: !!c.dim, dim: c.dim ?? SECTION_DIM[c.section] ?? 'phy', dk: !!c.options?.some(o => o.neutral), where: 'all', archived: !!c.archived,
});

export default function AdminQuestions() {
  const meta = useMeta();
  const { refresh } = useAuth();
  const { c } = useTheme();
  const q = useQuery({ queryKey: ['questions'], queryFn: () => api<QuestionsData>('/api/questions') });
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // opened from a survey: add a question to that part, for that village
  const params = useLocalSearchParams<{ add?: string; village?: string }>();
  const here = params.village ? meta.villages.find(v => v.id === Number(params.village)) ?? null : null;
  const scope = questionVillages(meta);
  const admin = scope === null;
  const newDraft = (section?: string) => emptyDraft(section, here ? 'here' : admin ? 'all' : 'mine');
  const [draft, setDraft] = useState<Draft | null>(() => (params.add && SECTIONS.some(s => s.id === params.add) ? newDraft(params.add) : null));
  if (!meta.rights.manageVillages) return <View style={{ flex: 1, backgroundColor: c.bg }}><TopBar title="Questions" /><Screen><Text>Only admins and supervisors can change the questions.</Text></Screen></View>;

  const custom = q.data?.custom ?? [];
  const save = async (d: Draft, extra: Partial<{ archived: boolean }> = {}) => {
    const body = {
      section: d.section, q: d.q, help: d.help, type: d.type, unit: d.unit,
      dim: d.scored && d.type === 'single' ? d.dim : null,
      options: d.type === 'single' || d.type === 'multi'
        ? [...d.options.map(o => ({ v: o.v, label: o.label, points: d.scored && o.points !== '' ? Number(o.points) : null })),
          ...(d.dk ? [{ v: 'DK', label: 'Don’t know', neutral: true }] : [])]
        : undefined,
      ...extra,
    };
    setSaving(true);
    try {
      const r = d.id
        ? await api<{ rescored: number }>(`/api/questions/${d.id}`, { method: 'PATCH', body })
        : await api('/api/questions', { method: 'POST', body: { ...body,
          villageIds: d.where === 'all' ? null : d.where === 'mine' ? scope : d.where === 'here' && here ? [here.id] : [] } });
      await refresh();
      await q.refetch();
      toast(extra.archived === true ? 'Question removed — earlier answers are kept'
        : extra.archived === false ? 'Question brought back'
          : d.id ? `Saved${(r as { rescored?: number }).rescored ? ` · ${(r as { rescored: number }).rescored} surveys rescored` : ''}`
            : d.where === 'all' ? 'Added — asked in every village from now on'
              : d.where === 'mine' ? `Added — asked in your ${scope?.length ?? 0} village${scope?.length === 1 ? '' : 's'}`
                : d.where === 'here' && here ? `Added — asked in ${here.name}` : 'Added — now choose the villages that ask it');
      setDraft(null);
      // back to the survey it was added from
      if (!d.id && d.where === 'choose') router.push('/admin/village-questions');
      else if (!d.id && params.add && router.canGoBack()) router.back();
    } catch (e: any) { toast(e.message, 'error'); } finally { setSaving(false); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <TopBar title="Questions" sub={`${SECTIONS.reduce((n, s) => n + s.items.filter(i => !isArchived(i.id)).length, 0)} questions · ${custom.filter(x => !x.archived).length} added here`}
        right={canChangeQuestions(meta) ? <IconButton icon="plus" onPress={() => setDraft(newDraft())} bg={c.brandSoft} color={c.brand} /> : undefined} />
      <Screen>
        <Card tone={c.brandSoft}>
          <Text v="small">Add questions for your region; they appear in the survey, the scores (if you choose), the spreadsheet export, reports and Ask the data. Built-in questions stay as they are, but each village can leave out the ones it does not need.{admin ? '' : ' As a supervisor you change the villages assigned to you, and the questions you added.'}</Text>
          {canChangeQuestions(meta) ? <Row gap={10} wrap style={{ marginTop: 12 }}>
            <Button title="Add a question" icon="plus" small onPress={() => setDraft(newDraft())} />
            <Button title="Choose questions for a village" icon="toggle-right" small kind="secondary" onPress={() => router.push('/admin/village-questions')} />
          </Row> : (
            <Text v="small" color={c.warning} style={{ marginTop: 10, fontFamily: FONT.semibold }}>No villages are assigned to you yet. Ask an admin to assign your villages in Users & approvals.</Text>
          )}
        </Card>
        {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : null}
        {SECTIONS.map(sec => {
          const items = sec.items;
          const added = items.filter(i => !isBuiltIn(i.id)).length;
          const isOpen = open === sec.id;
          return (
            <View key={sec.id}>
              <SectionTitle title={`${sec.id}. ${sec.title}`} sub={`${items.filter(i => !isArchived(i.id)).length} questions${added ? ` · ${added} added` : ''}`}
                right={<Button title={isOpen ? 'Hide' : 'Show'} small kind="ghost" onPress={() => setOpen(isOpen ? null : sec.id)} />} />
              {isOpen ? (
                <Card style={{ gap: 2 }}>
                  {items.map(it => {
                    const def = custom.find(x => x.id === it.id);
                    const gone = isArchived(it.id);
                    return (
                      <Row key={it.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.line, alignItems: 'flex-start', opacity: gone ? 0.55 : 1 }}>
                        <Text v="caption" faint style={{ width: 36, fontFamily: FONT.bold }}>{questionNo(it.id)}</Text>
                        <View style={{ flex: 1 }}>
                          <Text v="small">{it.q}</Text>
                          <Row gap={6} wrap style={{ marginTop: 4 }}>
                            {def ? <Badge label={gone ? 'removed' : 'added'} color={gone ? c.ink3 : c.lake} /> : null}
                            {it.dim ? <Badge label={DIMENSIONS.find(d => d.id === it.dim)!.short} color={DIM_COLORS[it.dim]} /> : <Badge label="not scored" color={c.ink3} />}
                            {q.data?.alwaysAsked.includes(it.id) ? <Badge label="always asked" color={c.ink3} icon="lock" /> : null}
                            {def && q.data?.answered[it.id] ? <Text v="caption" faint>{q.data.answered[it.id]} answers</Text> : null}
                          </Row>
                        </View>
                        {def && q.data?.editable.includes(def.id) ? <IconButton icon="edit-2" size={34} onPress={() => setDraft(draftOf(def))} /> : null}
                      </Row>
                    );
                  })}
                  {canChangeQuestions(meta) ? <Button title={`Add a question to ${sec.short}`} icon="plus" small kind="ghost" style={{ alignSelf: 'flex-start', marginTop: 8 }} onPress={() => setDraft(newDraft(sec.id))} /> : null}
                </Card>
              ) : null}
            </View>
          );
        })}
      </Screen>
      {draft ? <Editor draft={draft} setDraft={setDraft} saving={saving} onSave={save} answered={draft.id ? q.data?.answered[draft.id] ?? 0 : 0}
        admin={admin} mine={scope?.length ?? 0} hereName={here?.name} /> : null}
    </View>
  );
}

function Editor({ draft: d, setDraft, saving, onSave, answered, admin, mine, hereName }: {
  draft: Draft; setDraft: (d: Draft | null) => void; saving: boolean; onSave: (d: Draft, extra?: { archived: boolean }) => void; answered: number;
  /** admins may ask a question everywhere; supervisors only in their `mine` villages */
  admin: boolean; mine: number; hereName?: string;
}) {
  const { c } = useTheme();
  const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
  const choice = d.type === 'single' || d.type === 'multi';
  const canScore = d.type === 'single';
  const setOption = (i: number, patch: Partial<DraftOption>) => set({ options: d.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  const ready = d.q.trim().length >= 3 && (!choice || d.options.filter(o => o.label.trim()).length >= 2);
  return (
    <Sheet visible onClose={() => setDraft(null)} title={d.id ? `Change ${questionNo(d.id)}` : 'Add a question'}
      footer={<View style={{ gap: 10 }}>
        <Button title={d.id ? 'Save changes' : 'Add question'} icon="check" loading={saving} disabled={!ready} onPress={() => onSave(d)} />
        {d.id ? <Button title={d.archived ? 'Bring this question back' : 'Remove this question'} icon={d.archived ? 'rotate-ccw' : 'archive'} kind="ghost"
          onPress={() => onSave(d, { archived: !d.archived })} /> : null}
      </View>}>
      <View style={{ gap: 12 }}>
        {answered ? (
          <Row style={{ backgroundColor: c.warning + '20', borderRadius: 12, padding: 10 }}>
            <Feather name="info" size={16} color={c.warning} />
            <Text v="caption" style={{ flex: 1 }}>{answered} survey{answered === 1 ? ' has' : 's have'} answered this. Rewording keeps their answers; changing points rescores them. An answer someone chose cannot be removed.</Text>
          </Row>
        ) : null}
        <Text v="label" muted>Part of the survey</Text>
        <Row wrap gap={8}>
          {SECTIONS.map(s => <Chip key={s.id} label={s.short} active={d.section === s.id}
            onPress={() => set({ section: s.id, dim: SECTION_DIM[s.id] ?? d.dim })} />)}
        </Row>
        <Input label="Question" value={d.q} onChangeText={q => set({ q })} placeholder="e.g. Does the village rely on a glacier stream?" multiline />
        <Input label="Note for the person asking (optional)" value={d.help} onChangeText={help => set({ help })} placeholder="How to ask it, examples, what to count" multiline />

        <Text v="label" muted>Kind of answer</Text>
        <Row wrap gap={8}>
          {CUSTOM_TYPES.map(t => <Chip key={t.id} label={t.label} active={d.type === t.id}
            onPress={() => (d.id ? toast('The kind of answer cannot change — add a new question instead', 'error') : set({ type: t.id, scored: t.id === 'single' && d.scored }))} />)}
        </Row>

        {canScore ? (
          <Row style={{ justifyContent: 'space-between' }}>
            <View style={{ flex: 1 }}>
              <Text v="body" style={{ fontFamily: FONT.semibold }}>Counts toward the score</Text>
              <Text v="caption" muted>Each answer gives 0–100 points in a dimension, like the built-in questions.</Text>
            </View>
            <Switch value={d.scored} onValueChange={scored => set({ scored })} trackColor={{ true: c.brand, false: c.line }} />
          </Row>
        ) : null}
        {canScore && d.scored ? (
          <>
            <Text v="label" muted>Dimension</Text>
            <Row wrap gap={8}>
              {DIMENSIONS.map(x => <Chip key={x.id} label={x.short} color={DIM_COLORS[x.id]} active={d.dim === x.id} onPress={() => set({ dim: x.id })} />)}
            </Row>
          </>
        ) : null}

        {choice ? (
          <>
            <Row style={{ justifyContent: 'space-between' }}>
              <Text v="label" muted>Answers{d.scored ? ' and their points' : ''}</Text>
              <Row gap={6}>
                <Chip label="Yes / No" onPress={() => set({ options: YES_NO.map(o => ({ ...o })) })} />
                <Chip label="Agree 1–5" onPress={() => set({ options: AGREE.map(o => ({ ...o })) })} />
              </Row>
            </Row>
            {d.options.map((o, i) => (
              <Row key={o.v ?? `new-${i}`} gap={8}>
                <Input value={o.label} onChangeText={label => setOption(i, { label })} placeholder={`Answer ${i + 1}`} style={{ flex: 1 }} />
                {d.scored ? <Input value={o.points} onChangeText={points => setOption(i, { points: points.replace(/[^0-9]/g, '') })} placeholder="pts" keyboardType="numeric" style={{ width: 74 }} /> : null}
                <IconButton icon="x" size={34} onPress={() => set({ options: d.options.filter((_, j) => j !== i) })} />
              </Row>
            ))}
            <Button title="Add an answer" icon="plus" small kind="ghost" style={{ alignSelf: 'flex-start' }}
              onPress={() => set({ options: [...d.options, { label: '', points: '' }] })} />
            <Row style={{ justifyContent: 'space-between' }}>
              <Text v="small" style={{ flex: 1 }}>Also offer “Don’t know”{d.scored ? ' (scores the middle, 50)' : ''}</Text>
              <Switch value={d.dk} onValueChange={dk => set({ dk })} trackColor={{ true: c.brand, false: c.line }} />
            </Row>
          </>
        ) : null}
        {d.type === 'number' ? <Input label="Unit (optional)" value={d.unit} onChangeText={unit => set({ unit })} placeholder="e.g. animals, km, days" /> : null}

        {!d.id ? (
          <>
            <Text v="label" muted>Ask it in</Text>
            <Row wrap gap={8}>
              {hereName ? <Chip label={`Only ${hereName}`} icon="map-pin" active={d.where === 'here'} onPress={() => set({ where: 'here' })} /> : null}
              {admin ? <Chip label="Every village" icon="globe" active={d.where === 'all'} onPress={() => set({ where: 'all' })} />
                : <Chip label={`All my villages (${mine})`} icon="globe" active={d.where === 'mine'} onPress={() => set({ where: 'mine' })} />}
              <Chip label="Only villages I choose" icon="list" active={d.where === 'choose'} onPress={() => set({ where: 'choose' })} />
            </Row>
            {d.where === 'choose' ? <Text v="caption" muted>After adding, pick the villages on the next screen — it starts turned off everywhere.</Text> : null}
          </>
        ) : null}
      </View>
    </Sheet>
  );
}