import { procedure, router } from '@ts-pf/contract';
import { z } from 'zod';
import { organizationSchema } from '#data/schemas/organization.js';
import { postSchema } from '#data/schemas/post.js';
import { subscriberSchema } from '#data/schemas/subscriber.js';
import { userSchema } from '#data/schemas/user.js';
import { loginInput } from '#features/auth/api/commands/login.js';
import { logoutInput } from '#features/auth/api/commands/logout.js';
import { whoAmIInput } from '#features/auth/api/queries/who-am-i.js';
import { addMemberInput } from '#features/organizations/api/commands/add-member.js';
import { createOrganizationInput } from '#features/organizations/api/commands/create-organization.js';
import { listMineInput } from '#features/organizations/api/queries/list-mine.js';
import { publishPostInput } from '#features/posts/api/commands/publish-post.js';
import { savePostInput } from '#features/posts/api/commands/save-post.js';
import { unpublishPostInput } from '#features/posts/api/commands/unpublish-post.js';
import { subscribeToPostsInput } from '#features/subscribers/api/commands/subscribe.js';
import { createUserInput } from '#features/users/api/commands/create-user.js';
import { getUserInput } from '#features/users/api/queries/get-user.js';
import { clientErrors } from './client-errors.js';

/**
 * The API. HTTP serves it at `/rpc`, such as `POST /rpc/posts/save`.
 * Inputs are the use case schemas. Every procedure declares the same
 * client-facing domain errors. The use case decides which one it throws.
 */
const call = procedure.errors(clientErrors);

export const apiContract = router({
  auth: {
    login: call
      .input(loginInput)
      .output(z.object({ token: z.string().min(1) })),
    logout: call.input(logoutInput).output(z.null()),
    whoAmI: call.input(whoAmIInput).output(userSchema),
  },
  users: {
    create: call.input(createUserInput).output(userSchema),
    get: call.input(getUserInput).output(userSchema),
  },
  organizations: {
    create: call.input(createOrganizationInput).output(organizationSchema),
    addMember: call.input(addMemberInput).output(userSchema),
    listMine: call.input(listMineInput).output(z.array(organizationSchema)),
  },
  posts: {
    save: call.input(savePostInput).output(postSchema),
    // ts-pf types this input as the schema output, so `.default(false)` is required here.
    publish: call.input(publishPostInput).output(postSchema),
    unpublish: call.input(unpublishPostInput).output(postSchema),
  },
  subscribers: {
    // ts-pf types this input as the schema output, so `.default(['email'])` is required here.
    subscribe: call.input(subscribeToPostsInput).output(subscriberSchema),
  },
});
