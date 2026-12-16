import { prisma } from '../repositories/prisma'
import { log } from '../utils/logger'

export class HealthService {
  async check() {
    try {
      await prisma.$queryRaw`SELECT 1`
    } catch (err) {
      log('health: banco fora', err)
      throw err
    }
  }
}
