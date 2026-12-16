import { prisma } from './prisma'

export interface StatsRepository {
  getCounts(): Promise<{
    statusRows: { status: string; _count: { _all: number } }[]
    categoryRows: { category: string | null; _count: { _all: number } }[]
    priorityRows: { priority: string | null; _count: { _all: number } }[]
  }>
}

export const statsRepository: StatsRepository = {
  async getCounts() {
    const [statusRows, categoryRows, priorityRows] = await Promise.all([
      prisma.ticket.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.ticket.groupBy({ by: ['category'], _count: { _all: true } }),
      prisma.ticket.groupBy({ by: ['priority'], _count: { _all: true } }),
    ])
    return { statusRows, categoryRows, priorityRows }
  },
}
