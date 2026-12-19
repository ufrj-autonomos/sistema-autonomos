import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { prisma } from '@/lib/prisma';
import { db as institutionalDb } from '@/lib/institutional/db';
import { createNotification } from '@/lib/notifications';
import {
  canUserManageDisciplinary,
  getMemberDisciplinarySummary,
} from '@/lib/disciplinary/service';

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 });

    const { id } = await params;
    const warning = await prisma.disciplinaryWarning.findUnique({
      where: { id },
      include: {
        member: {
          select: {
            id: true,
            teamId: true,
            active: true,
            inactivationReason: true,
            institutionalMemberId: true,
          },
        },
      },
    });

    if (!warning) {
      return NextResponse.json({ error: 'Ocorrência não encontrada.' }, { status: 404 });
    }

    if (!canUserManageDisciplinary(user, warning.member.teamId)) {
      return NextResponse.json({ error: 'Você não tem permissão para revogar esta punição.' }, { status: 403 });
    }

    await prisma.disciplinaryWarning.delete({
      where: { id },
    });

    const summary = await getMemberDisciplinarySummary(warning.memberId);

    const wasExpelledByDisciplinary =
      !warning.member.active &&
      Boolean(warning.member.inactivationReason?.startsWith('Expulsão'));
    const shouldReactivate =
      wasExpelledByDisciplinary && Boolean(summary && summary.totalWarnings < 3);

    if (shouldReactivate) {
      await prisma.member.update({
        where: { id: warning.memberId },
        data: {
          active: true,
          inactivatedAt: null,
          inactivationReason: null,
        },
      });

      if (warning.member.institutionalMemberId && process.env.INSTITUTIONAL_DATABASE_URL) {
        try {
          await institutionalDb.institutionalMember.update({
            where: { id: warning.member.institutionalMemberId },
            data: {
              active: true,
              leftYear: null,
            },
          });
        } catch (syncErr) {
          console.warn('Falha ao reativar membro no banco institucional:', syncErr);
        }
      }
    }

    await createNotification({
      recipientId: warning.memberId,
      category: 'DISCIPLINARY',
      title: 'Punição revogada',
      message: shouldReactivate
        ? 'Uma ocorrência disciplinar foi revogada pela gestão e seu acesso foi reativado.'
        : 'Uma ocorrência disciplinar registrada no seu histórico foi revogada pela gestão.',
      link: '/',
    });

    return NextResponse.json({
      success: true,
      reactivated: shouldReactivate,
      summary,
    });
  } catch (error) {
    console.error('Erro ao revogar punição disciplinar:', error);
    return NextResponse.json({ error: 'Erro ao revogar punição.' }, { status: 500 });
  }
}

