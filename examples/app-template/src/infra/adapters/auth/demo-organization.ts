import type { OrganizationEntity } from '#data/entities/organization.js';

type OrganizationProps = ConstructorParameters<typeof OrganizationEntity>[0];

export const demoOrganization: OrganizationProps = {
  id: 'hexok',
  name: 'Hexok Blog',
};
