import type { UserEntity } from '#data/entities/user.js';
import { demoOrganization } from './demo-organization.js';

type UserProps = ConstructorParameters<typeof UserEntity>[0];

export const demoTenancyUsers: readonly UserProps[] = [
  { id: 'ada', name: 'Ada', organizationIds: [demoOrganization.id] },
  { id: 'bea', name: 'Bea', organizationIds: [demoOrganization.id] },
];
