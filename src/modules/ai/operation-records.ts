export interface AiOperationContext {
  userId: string;
  requestId: string;
  route: '/api/forms/interpret' | '/api/forms/revise' | '/api/forms/edit/interpret' | '/api/forms/edit/revise';
}
