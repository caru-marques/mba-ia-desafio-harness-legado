import { Router } from 'express'
import { healthService } from '../../composition'

const router = Router()

router.get('/', async (_req, res) => {
  try {
    await healthService.check()
    res.json({ status: 'ok', db: 'ok' })
  } catch {
    res.status(503).json({ error: 'db_unavailable', message: 'Banco de dados não responde' })
  }
})

export default router
