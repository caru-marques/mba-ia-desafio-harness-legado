import { HttpError } from '../domain/http-error'
import { CurrentUser } from '../domain/ticket'
import { suggestReply } from '../integrations/ai-client'
import { UserRepository } from '../repositories/user-repository'
import { TicketService } from './ticket-service'

export class SuggestionService {
  constructor(
    private tickets: TicketService,
    private users: UserRepository,
  ) {}

  async suggest(user: CurrentUser, ticketId: string): Promise<string> {
    if (user.role === 'customer') {
      throw new HttpError(403, 'forbidden', 'Só atendentes e admins podem pedir sugestão')
    }
    const ticket = await this.tickets.getById(user, ticketId)
    const customer = await this.users.findById(ticket.customerId)
    const customerName = customer ? customer.name : 'cliente'
    return suggestReply({ customerName, title: ticket.title, description: ticket.description })
  }
}
