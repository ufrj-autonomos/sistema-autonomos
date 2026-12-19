import { meetingMinutesResponsibility } from './responsibility';
import { db as institutionalDb } from '@/lib/institutional/db';
import { prisma } from '@/lib/prisma';
import type { SafeUser } from '@/lib/session';
import { hasEffectiveRole, hasManagementAccess } from '@/lib/access-policy';
import {
  isDualDivisionTechnicalMember,
  isOperationalActiveMember,
  memberBelongsToDivisionTeam,
} from '@/lib/member-fields';
import type { MeetingAttendanceStatus } from '@prisma/client';

export interface MeetingPeriodSummary {
  id: string;
  code: string;
  name: string;
  description: string | null;
  startsAt: string | null;
  endsAt: string | null;
  isCurrent: boolean;
  archivedAt: string | null;
  meetingsCount: number;
  coveredDatesLabel: string;
}

export interface AreaDefinition {
  area: string;
  teamId: number | null;
  label: string;
  teamSlug: 'nautilus' | 'harpia' | 'autonomos';
  icon: string;
  coordinator?: string;
}

export interface TeamComparisonSummary {
  teamId: number | null;
  slug: 'harpia' | 'nautilus' | 'autonomos';
  name: string;
  color: string;
  icon: string;
  meetingsCount: number;
  membersCount: number;
  presences: number;
  absences: number;
  pct: number;
}

export const KNOWN_AREAS: AreaDefinition[] = [
  { area: 'Software', teamId: 2, label: 'Software', teamSlug: 'harpia', icon: '🖥️', coordinator: 'Gabriel Gaspar' },
  { area: 'Mecânica', teamId: 2, label: 'Mecânica', teamSlug: 'harpia', icon: '⚙️', coordinator: 'Gabriel Facundo' },
  { area: 'Eletrônica', teamId: 2, label: 'Eletrônica', teamSlug: 'harpia', icon: '🔌', coordinator: 'Derek Werneck' },
  { area: 'Software', teamId: 1, label: 'Software', teamSlug: 'nautilus', icon: '🖥️' },
  { area: 'Mecânica', teamId: 1, label: 'Mecânica', teamSlug: 'nautilus', icon: '⚙️' },
  { area: 'Eletrônica', teamId: 1, label: 'Eletrônica', teamSlug: 'nautilus', icon: '🔌' },
  { area: 'Gestão', teamId: null, label: 'Gente e Gestão', teamSlug: 'autonomos', icon: '👥', coordinator: 'Henrique' },
  { area: 'Marketing', teamId: null, label: 'Marketing', teamSlug: 'autonomos', icon: '📲', coordinator: 'Thiago' },
  { area: 'Geral', teamId: null, label: 'Reunião Geral', teamSlug: 'autonomos', icon: '🏛️' },
];

export function isGeneralAutonomosMeeting(input: { area: string; teamId: number | null }): boolean {
  return input.area === 'Geral' && input.teamId === null;
}

export function canUserManageMeetings(user: SafeUser, targetTeamId?: number | null): boolean {
  if (hasEffectiveRole(user, 'ADMIN')) return true;
  if (hasEffectiveRole(user, 'COORDINATOR')) {
    if (targetTeamId === undefined) return true;
    return memberBelongsToDivisionTeam(user, targetTeamId);
  }
  return false;
}

export function getVisibleAreasForUser(user: SafeUser): AreaDefinition[] {
  const isAdmin = hasEffectiveRole(user, 'ADMIN');

  let list: AreaDefinition[] = [];
  if (isAdmin) {
    list = KNOWN_AREAS;
  } else if (isDualDivisionTechnicalMember(user)) {
    list = KNOWN_AREAS.filter((a) => a.teamId === 1 || a.teamId === 2);
  } else if (user.teamId === 2) {
    list = KNOWN_AREAS.filter((a) => a.teamId === 2);
  } else if (user.teamId === 1) {
    list = KNOWN_AREAS.filter((a) => a.teamId === 1);
  } else {
    list = KNOWN_AREAS.filter((a) => a.teamId === null);
  }

  const generalArea = KNOWN_AREAS.find((a) => isGeneralAutonomosMeeting(a));
  if (generalArea && !list.some((a) => isGeneralAutonomosMeeting(a))) {
    list = [...list, generalArea];
  }

  return list.map((a) => {
    let label = a.label;
    if (a.area === 'Geral' && a.teamId === null) {
      label = isAdmin ? 'Reunião Geral (Autônomos)' : 'Reunião Geral';
    } else if (isAdmin) {
      if (a.teamSlug === 'harpia') {
        label = `${a.area} (Harpia)`;
      } else if (a.teamSlug === 'nautilus') {
        label = `${a.area} (Nautilus)`;
      } else if (a.teamSlug === 'autonomos') {
        label = a.area === 'Gestão' ? 'Gente e Gestão (Geral)' : `${a.area} (Geral)`;
      }
    } else {
      label = a.area === 'Gestão' ? 'Gente e Gestão' : a.area;
    }
    return {
      ...a,
      label,
    };
  });
}

export function calculateAttendanceScore(status: MeetingAttendanceStatus | string): { presence: number; absence: number; counted: boolean } {
  switch (status) {
    case 'PRESENT':
    case 'JUSTIFIED':
      return { presence: 1.0, absence: 0, counted: true };
    case 'LATE':
      return { presence: 0.5, absence: 0.5, counted: true };
    case 'ABSENT':
      return { presence: 0, absence: 1.0, counted: true };
    case 'NOT_A_MEMBER':
    case 'NO_MEETING':
    default:
      return { presence: 0, absence: 0, counted: false };
  }
}

export function getFrequencyStatus(pct: number, totalMeetings: number): { label: string; tone: 'green' | 'yellow' | 'red' | 'gray' } {
  if (totalMeetings === 0) return { label: 'Aguardando Reuniões', tone: 'gray' };
  if (pct >= 85) return { label: '🟢 Excelente', tone: 'green' };
  if (pct >= 75) return { label: '🟡 Regular', tone: 'yellow' };
  return { label: '🔴 Atenção', tone: 'red' };
}

export async function listMeetingPeriods(): Promise<MeetingPeriodSummary[]> {
  const periods = await prisma.meetingPeriod.findMany({
    orderBy: [{ isCurrent: 'desc' }, { startsAt: 'desc' }, { createdAt: 'desc' }],
  });

  const distinctInMeetings = await prisma.meeting.findMany({
    select: { period: true },
    distinct: ['period'],
  });

  const existingCodes = new Set(periods.map((p) => p.code));
  for (const m of distinctInMeetings) {
    if (!existingCodes.has(m.period)) {
      const dates = await prisma.meeting.aggregate({
        where: { period: m.period },
        _min: { date: true },
        _max: { date: true },
      });
      const created = await prisma.meetingPeriod.create({
        data: {
          code: m.period,
          name: `Semestre ${m.period}`,
          startsAt: dates._min.date,
          endsAt: dates._max.date,
          isCurrent: false,
        },
      });
      periods.push(created);
      existingCodes.add(m.period);
    }
  }

  const counts = await prisma.meeting.groupBy({
    by: ['period'],
    _count: { id: true },
    _min: { date: true },
    _max: { date: true },
  });
  const countMap = new Map(counts.map((c) => [c.period, c]));

  return periods.map((p) => {
    const stats = countMap.get(p.code);
    const meetingsCount = stats?._count.id || 0;
    const minDate = stats?._min.date || p.startsAt;
    const maxDate = stats?._max.date || p.endsAt;

    let coveredDatesLabel = 'Aguardando reuniões';
    if (minDate && maxDate) {
      const minStr = new Date(minDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
      const maxStr = new Date(maxDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
      coveredDatesLabel = minStr === maxStr ? minStr : `${minStr} a ${maxStr}`;
    } else if (minDate) {
      coveredDatesLabel = `A partir de ${new Date(minDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}`;
    }

    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      startsAt: minDate ? new Date(minDate).toISOString() : null,
      endsAt: maxDate ? new Date(maxDate).toISOString() : null,
      isCurrent: p.isCurrent,
      archivedAt: p.archivedAt?.toISOString() || null,
      meetingsCount,
      coveredDatesLabel,
    };
  });
}

export async function createNewMeetingPeriod(
  user: SafeUser,
  input: { code: string; name?: string; description?: string }
): Promise<MeetingPeriodSummary> {
  if (!hasManagementAccess(user)) {
    throw new Error('Apenas Coordenadores, Gestão e Administradores podem reiniciar ciclos de reuniões.');
  }

  const cleanCode = input.code.trim();
  if (!cleanCode) {
    throw new Error('O código do período é obrigatório (ex: 27.1).');
  }

  const existing = await prisma.meetingPeriod.findUnique({
    where: { code: cleanCode },
  });
  if (existing) {
    throw new Error(`O período "${cleanCode}" já existe.`);
  }

  return await prisma.$transaction(async (tx) => {
    const current = await tx.meetingPeriod.findFirst({
      where: { isCurrent: true },
    });

    if (current) {
      const dates = await tx.meeting.aggregate({
        where: { period: current.code },
        _max: { date: true },
      });
      await tx.meetingPeriod.update({
        where: { id: current.id },
        data: {
          isCurrent: false,
          archivedAt: new Date(),
          endsAt: dates._max.date || new Date(),
        },
      });
    }

    const created = await tx.meetingPeriod.create({
      data: {
        code: cleanCode,
        name: input.name?.trim() || `Semestre ${cleanCode}`,
        description: input.description?.trim() || null,
        startsAt: new Date(),
        isCurrent: true,
      },
    });

    return {
      id: created.id,
      code: created.code,
      name: created.name,
      description: created.description,
      startsAt: created.startsAt ? created.startsAt.toISOString() : null,
      endsAt: null,
      isCurrent: true,
      archivedAt: null,
      meetingsCount: 0,
      coveredDatesLabel: 'Novo ciclo iniciado',
    };
  });
}

export async function getMeetingsDashboardData(user: SafeUser, requestedPeriod?: string) {
  const visibleAreas = getVisibleAreasForUser(user);
  const periods = await listMeetingPeriods();

  // Resolver período solicitado ou atual
  const currentPeriodCode = periods.find((p) => p.isCurrent)?.code || '26.2';
  const period = (!requestedPeriod || requestedPeriod === 'current') ? currentPeriodCode : requestedPeriod;
  const periodMeta = periods.find((p) => p.code === period) || null;
  const isArchived = Boolean(periodMeta && !periodMeta.isCurrent);

  // Buscar todas as reuniões do período no escopo da equipe do usuário (Admin vê todas; Reunião Geral é visível a todos)
  const isAdmin = hasEffectiveRole(user, 'ADMIN');
  const isDualTechnical = !isAdmin && isDualDivisionTechnicalMember(user);
  const meetingWhere = isAdmin
    ? { period }
    : {
        period,
        OR: [
          { teamId: isDualTechnical ? { in: [1, 2] } : user.teamId ?? null },
          { area: 'Geral', teamId: null },
        ],
      };

  const allMeetings = await prisma.meeting.findMany({
    where: meetingWhere,
    include: {
      attendances: {
        include: {
          member: {
            select: { id: true, name: true, avatar: true, area: true, teamId: true, active: true, status: true },
          },
        },
      },
    },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  });

  // Buscar todos os membros ativos que pertencem a equipes (excluindo alumni / inativos / orientadores)
  // e reaproveitar a mesma consulta para resolver fotos institucionais caso Member.avatar esteja vazio
  let inactiveInstIds = new Set<number>();
  const instPhotoById = new Map<number, string>();
  const instById = new Map<number, { id: number; active: boolean; role: string; area: string; photo: string | null }>();
  if (process.env.INSTITUTIONAL_DATABASE_URL) {
    try {
      const instRows = await institutionalDb.institutionalMember.findMany({
        select: { id: true, active: true, role: true, area: true, photo: true },
      });
      for (const row of instRows) {
        instById.set(row.id, row);
        if (!isOperationalActiveMember(row)) {
          inactiveInstIds.add(row.id);
        } else if (row.photo?.trim()) {
          instPhotoById.set(row.id, row.photo.trim());
        }
      }
    } catch (e) {
      console.warn('Falha ao checar status/fotos no banco institucional:', e);
    }
  }

  const rawMembers = await prisma.member.findMany({
    where: {
      active: true,
      status: { notIn: ['SUSPENDED', 'REJECTED'] },
    },
    select: { id: true, name: true, email: true, avatar: true, area: true, role: true, teamId: true, active: true, status: true, institutionalMemberId: true },
  });

  const allMembers = rawMembers
    .filter((m) => {
      const inst = m.institutionalMemberId ? instById.get(m.institutionalMemberId) : undefined;
      return isOperationalActiveMember(m, inst) && !(m.institutionalMemberId && inactiveInstIds.has(m.institutionalMemberId));
    })
    .map((m) => ({
      ...m,
      avatar:
        m.avatar?.trim() ||
        (m.institutionalMemberId ? instPhotoById.get(m.institutionalMemberId) ?? null : null),
    }));

  const activeMemberById = new Map(allMembers.map((m) => [m.id, m]));

  const activeMemberIds = new Set(allMembers.map((m) => m.id));

  // Estatísticas por Membro em todo o período (apenas membros ativos)
  const memberStatsMap = new Map<
    string,
    {
      id: string;
      name: string;
      avatar: string | null;
      area: string;
      teamId: number | null;
      presences: number;
      absences: number;
      meetings: number;
      pct: number;
    }
  >();

  for (const m of allMeetings) {
    for (const a of m.attendances) {
      if (!activeMemberIds.has(a.memberId)) continue;

      if (!memberStatsMap.has(a.memberId)) {
        memberStatsMap.set(a.memberId, {
          id: a.memberId,
          name: a.member.name,
          avatar: activeMemberById.get(a.memberId)?.avatar ?? a.member.avatar ?? null,
          area: m.area,
          teamId: m.teamId,
          presences: 0,
          absences: 0,
          meetings: 0,
          pct: 0,
        });
      }
      const s = memberStatsMap.get(a.memberId)!;
      const score = calculateAttendanceScore(a.status);
      if (score.counted) {
        s.meetings += 1;
        s.presences += score.presence;
        s.absences += score.absence;
      }
    }
  }

  // Recalcular % por membro
  const memberStatsList = Array.from(memberStatsMap.values()).map((s) => ({
    ...s,
    pct: s.meetings > 0 ? (s.presences / s.meetings) * 100 : 0,
  }));

  // Consolidado por Área (apenas áreas visíveis ao usuário; Admin vê todas)
  const targetAreas = visibleAreas;
  const areaSummaries = targetAreas.map((def) => {
    const areaMeetings = allMeetings.filter(
      (m) => m.area === def.area && m.teamId === def.teamId
    );

    const memberIds = new Set<string>();
    let totalP = 0;
    let totalA = 0;

    for (const m of areaMeetings) {
      for (const att of m.attendances) {
        if (!activeMemberIds.has(att.memberId)) continue;
        memberIds.add(att.memberId);
        const score = calculateAttendanceScore(att.status);
        if (score.counted) {
          totalP += score.presence;
          totalA += score.absence;
        }
      }
    }

    const totalCalculated = totalP + totalA;
    const pct = totalCalculated > 0 ? (totalP / totalCalculated) * 100 : 0;
    const status = getFrequencyStatus(pct, areaMeetings.length);

    return {
      area: def.area,
      teamId: def.teamId,
      label: def.label,
      teamSlug: def.teamSlug,
      icon: def.icon,
      coordinator: def.coordinator || 'Não definido',
      meetingsCount: areaMeetings.length,
      membersCount: memberIds.size,
      presences: totalP,
      absences: totalA,
      pct: Number(pct.toFixed(1)),
      status,
    };
  });

  // Comparação de Reuniões por Equipe (Harpia, Nautilus, Autônomos Geral)
  const teamComparison: TeamComparisonSummary[] = [
    {
      teamId: 2,
      slug: 'harpia' as const,
      name: 'Harpia',
      color: '#A346CC',
      icon: '☁️',
      meetingsCount: allMeetings.filter((m) => m.teamId === 2).length,
      membersCount: allMembers.filter((m) => memberBelongsToDivisionTeam(m, 2)).length,
      presences: 0,
      absences: 0,
      pct: 0,
    },
    {
      teamId: 1,
      slug: 'nautilus' as const,
      name: 'Nautilus',
      color: '#387aef',
      icon: '🌊',
      meetingsCount: allMeetings.filter((m) => m.teamId === 1).length,
      membersCount: allMembers.filter((m) => memberBelongsToDivisionTeam(m, 1)).length,
      presences: 0,
      absences: 0,
      pct: 0,
    },
    {
      teamId: null,
      slug: 'autonomos' as const,
      name: 'Autônomos Geral',
      color: '#10b981',
      icon: '🤖',
      meetingsCount: allMeetings.filter((m) => m.teamId === null).length,
      membersCount: allMembers.filter((m) => m.teamId === null).length,
      presences: 0,
      absences: 0,
      pct: 0,
    },
  ].map((team) => {
    const teamMeetings = allMeetings.filter((m) => m.teamId === team.teamId);
    let p = 0;
    let a = 0;
    for (const m of teamMeetings) {
      for (const att of m.attendances) {
        if (!activeMemberIds.has(att.memberId)) continue;
        const score = calculateAttendanceScore(att.status);
        if (score.counted) {
          p += score.presence;
          a += score.absence;
        }
      }
    }
    const tot = p + a;
    return {
      ...team,
      presences: p,
      absences: a,
      pct: tot > 0 ? Number(((p / tot) * 100).toFixed(1)) : 0,
    };
  });

  // Métricas Gerais do Painel Executivo (no escopo da equipe do usuário, ou global para Admin)
  const scopedMembersList = isAdmin
    ? memberStatsList
    : isDualTechnical
      ? memberStatsList.filter((s) => s.teamId === 1 || s.teamId === 2)
      : memberStatsList.filter((s) => s.teamId === user.teamId);

  const scopedMeetings = isAdmin
    ? allMeetings
    : isDualTechnical
      ? allMeetings.filter((m) => m.teamId === 1 || m.teamId === 2)
      : allMeetings.filter((m) => m.teamId === user.teamId);

  let totalPresences = 0;
  let totalAbsences = 0;
  let perfectCount = 0;

  for (const s of scopedMembersList) {
    totalPresences += s.presences;
    totalAbsences += s.absences;
    if (s.meetings > 0 && s.pct >= 99.9) perfectCount++;
  }

  const grandTotal = totalPresences + totalAbsences;
  const overallRate = grandTotal > 0 ? (totalPresences / grandTotal) * 100 : 0;
  const overallStatus = getFrequencyStatus(overallRate, scopedMeetings.length);

  // Top 5 Membros com Menor Frequência no escopo da equipe
  const lowFrequencyMembers = scopedMembersList
    .filter((s) => s.meetings > 0 && s.pct < 75)
    .sort((a, b) => a.pct - b.pct || b.absences - a.absences)
    .slice(0, 5);

  // Mural dos Mais Presentes no escopo da equipe:
  // Os 5 membros com melhor presença, e se houver mais de 5 com 100%, mostra todos os de 100%
  const sortedActiveMembers = scopedMembersList
    .filter((s) => s.meetings > 0)
    .sort((a, b) => b.pct - a.pct || b.meetings - a.meetings || b.presences - a.presences || a.name.localeCompare(b.name, 'pt-BR'));

  const membersWith100 = sortedActiveMembers.filter((s) => s.pct >= 99.9);
  const topPresentMembers = membersWith100.length > 5
    ? membersWith100
    : sortedActiveMembers.slice(0, 5);

  // Detalhamento por Área permitida para o usuário (Matriz de Reuniões)
  const detailedAreas = visibleAreas.map((def) => {
    const areaMeetings = allMeetings.filter(
      (m) => m.area === def.area && m.teamId === def.teamId
    );

    // Membros ativos da equipe cadastrados nesta área
    const memberMap = new Map<
      string,
      {
        id: string;
        name: string;
        avatar: string | null;
        attendances: Record<string, { status: MeetingAttendanceStatus; notes: string | null; attendanceId: string }>;
        presences: number;
        absences: number;
        total: number;
        pct: number;
      }
    >();

    // Inicializar membros ativos cadastrados na área (Reunião Geral inclui todos os membros ativos)
    const isGeneral = isGeneralAutonomosMeeting(def);
    allMembers
      .filter((m) => {
        if (isGeneral) return true;
        if (!memberBelongsToDivisionTeam(m, def.teamId)) return false;
        return m.area.toLowerCase().includes(def.area.toLowerCase());
      })
      .forEach((m) => {
        memberMap.set(m.id, {
          id: m.id,
          name: m.name,
          avatar: m.avatar,
          attendances: {},
          presences: 0,
          absences: 0,
          total: 0,
          pct: 0,
        });
      });

    // Alimentar com os registros reais apenas para membros ativos da equipe
    for (const meeting of areaMeetings) {
      for (const att of meeting.attendances) {
        if (!activeMemberIds.has(att.memberId)) continue;

        if (!memberMap.has(att.memberId)) {
          const activeMem = allMembers.find((m) => m.id === att.memberId);
          if (activeMem && (isGeneral || activeMem.teamId === def.teamId || (def.teamId === null && activeMem.teamId === null))) {
            memberMap.set(att.memberId, {
              id: att.memberId,
              name: att.member.name,
              avatar: activeMem.avatar ?? att.member.avatar ?? null,
              attendances: {},
              presences: 0,
              absences: 0,
              total: 0,
              pct: 0,
            });
          } else {
            continue;
          }
        }

        const mObj = memberMap.get(att.memberId)!;
        mObj.attendances[meeting.id] = {
          status: att.status,
          notes: att.notes,
          attendanceId: att.id,
        };
        const score = calculateAttendanceScore(att.status);
        if (score.counted) {
          mObj.total += 1;
          mObj.presences += score.presence;
          mObj.absences += score.absence;
        }
      }
    }

    // Para membros ativos da área que não tinham registro na tabela daquela reunião, definir como NOT_A_MEMBER ('N')
    for (const mObj of memberMap.values()) {
      for (const meeting of areaMeetings) {
        if (!mObj.attendances[meeting.id]) {
          mObj.attendances[meeting.id] = {
            status: 'NOT_A_MEMBER',
            notes: null,
            attendanceId: '',
          };
        }
      }
    }

    const membersList = Array.from(memberMap.values())
      .map((m) => ({
        ...m,
        pct: m.total > 0 ? (m.presences / m.total) * 100 : 0,
        status: getFrequencyStatus(m.total > 0 ? (m.presences / m.total) * 100 : 0, m.total),
      }))
      .sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name, 'pt-BR'));

    return {
      def: {
        ...def,
        canEdit: canUserManageMeetings(user, def.teamId),
      },
      meetings: areaMeetings.map((m) => ({
        id: m.id,
        title: m.title,
        date: m.date.toISOString(),
        description: m.description,
        hasMinutes: Boolean(m.minutes?.trim()),
        minutesSummary: m.minutesSummary,
        minutesSummarySource: m.minutesSummarySource,
        minutesUpdatedAt: m.minutesUpdatedAt?.toISOString() || null,
      })),
      members: membersList,
    };
  });

  return {
    period,
    periods,
    periodMeta,
    isArchived,
    isAdmin: hasEffectiveRole(user, 'ADMIN'),
    canEdit: canUserManageMeetings(user),
    visibleAreas,
    overview: {
      totalMembers: scopedMembersList.length,
      totalMeetings: scopedMeetings.length,
      totalPresences,
      totalAbsences,
      overallRate: Number(overallRate.toFixed(1)),
      overallStatus,
      perfectCount,
      teamComparison,
      areaSummaries,
      lowFrequencyMembers,
      perfectFrequencyMembers: topPresentMembers,
      topPresentMembers,
    },
    detailedAreas,
  };
}


export async function pendingMeetingMinutes(user: SafeUser) {
  if (!hasEffectiveRole(user, ['COORDINATOR', 'ADMIN'])) return { total: 0, meetings: [] };
  const office = user.institutionalMemberId && process.env.INSTITUTIONAL_DATABASE_URL
    ? await institutionalDb.institutionalMember.findUnique({ where: { id: user.institutionalMemberId }, select: { role: true, area: true, teamId: true } }).catch(() => null)
    : null;
  const scope = meetingMinutesResponsibility(user, office);
  if (!scope) return { total: 0, meetings: [] };
  const where = {
    AND: [
      { OR: [{ minutes: null }, { minutes: '' }] },
      isDualDivisionTechnicalMember({ area: scope.area, teamId: scope.teamId })
        ? { teamId: { in: [1, 2] } }
        : { teamId: scope.teamId },
      { area: scope.area },
    ],
  };
  const [total, meetings] = await Promise.all([
    prisma.meeting.count({ where }),
    prisma.meeting.findMany({ where, select: { id: true, title: true, date: true, area: true, teamId: true, period: true }, orderBy: [{ date: 'desc' }, { id: 'asc' }], take: 6 }),
  ]);
  return { total, meetings };
}
