import { Controller, Get, Post } from '@nestjs/common';

export interface CreateUserDto {
  email: string;
  name: string;
}

/**
 * Handles user management endpoints.
 */
@Controller('/api/users')
export class UsersController {
  private readonly serviceName = 'users';

  /**
   * Lists all registered users.
   */
  @Get('/')
  async listUsers(limit: number = 20): Promise<string[]> {
    return [`${this.serviceName}:${limit}`];
  }

  /**
   * Creates a new user account.
   */
  @Post('/:orgId')
  async createUser(orgId: string, payload: CreateUserDto): Promise<{ id: string }> {
    return { id: `${orgId}-${payload.email}` };
  }
}
