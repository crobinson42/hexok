import { createImplementer } from '@ts-pf/server';
import type { Login } from '#features/auth/api/commands/login.js';
import type { Logout } from '#features/auth/api/commands/logout.js';
import type { WhoAmI } from '#features/auth/api/queries/who-am-i.js';
import type { SessionJwt } from '#features/auth/ports/session-jwt.js';
import type { AddMember } from '#features/organizations/api/commands/add-member.js';
import type { CreateOrganization } from '#features/organizations/api/commands/create-organization.js';
import type { ListMine } from '#features/organizations/api/queries/list-mine.js';
import type { PublishPost } from '#features/posts/api/commands/publish-post.js';
import type { SavePost } from '#features/posts/api/commands/save-post.js';
import type { UnpublishPost } from '#features/posts/api/commands/unpublish-post.js';
import type { SubscribeToPosts } from '#features/subscribers/api/commands/subscribe.js';
import type { CreateUser } from '#features/users/api/commands/create-user.js';
import type { GetUser } from '#features/users/api/queries/get-user.js';
import type { AuthenticatedCtx } from '#shared/authenticated-use-case.js';
import type { PublicCtx } from '#shared/public-use-case.js';
import type { RpcCtx } from './caller-context.js';
import { apiContract } from './contract.js';
import { rpcErrors } from './rpc-errors.js';

export type Api = {
  login: Login;
  logout: Logout;
  whoAmI: WhoAmI;
  createUser: CreateUser;
  getUser: GetUser;
  createOrganization: CreateOrganization;
  addMember: AddMember;
  listMine: ListMine;
  savePost: SavePost;
  publishPost: PublishPost;
  unpublishPost: UnpublishPost;
  subscribeToPosts: SubscribeToPosts;
};

/** The family guard is the runtime check. This only satisfies `AuthenticatedCtx`. */
function signedIn(ctx: PublicCtx): AuthenticatedCtx {
  return ctx as AuthenticatedCtx;
}

/** Each procedure calls one use case. Login and logout also use `sessions`. */
export function createApiApp(api: Api, sessions: SessionJwt) {
  const impl = createImplementer(apiContract).$context<RpcCtx>();
  return impl.use(rpcErrors).router({
    auth: {
      login: impl.auth.login.handler(async ({ context, input }) => {
        const caller = await api.login.execute(context.api, input);
        return { token: await sessions.toJwt(caller) };
      }),
      logout: impl.auth.logout.handler(async ({ context, input }) => {
        await api.logout.execute(signedIn(context.api), input);
        await sessions.revoke(context.token);
        return null;
      }),
      whoAmI: impl.auth.whoAmI.handler(async ({ context, input }) =>
        (await api.whoAmI.execute(signedIn(context.api), input)).toJSON(),
      ),
    },
    users: {
      create: impl.users.create.handler(async ({ context, input }) =>
        (await api.createUser.execute(context.api, input)).toJSON(),
      ),
      get: impl.users.get.handler(async ({ context, input }) =>
        (await api.getUser.execute(signedIn(context.api), input)).toJSON(),
      ),
    },
    organizations: {
      create: impl.organizations.create.handler(async ({ context, input }) =>
        (
          await api.createOrganization.execute(signedIn(context.api), input)
        ).toJSON(),
      ),
      addMember: impl.organizations.addMember.handler(
        async ({ context, input }) =>
          (await api.addMember.execute(signedIn(context.api), input)).toJSON(),
      ),
      listMine: impl.organizations.listMine.handler(
        async ({ context, input }) =>
          (await api.listMine.execute(signedIn(context.api), input)).map(
            (organization) => organization.toJSON(),
          ),
      ),
    },
    posts: {
      save: impl.posts.save.handler(async ({ context, input }) =>
        (await api.savePost.execute(signedIn(context.api), input)).toJSON(),
      ),
      publish: impl.posts.publish.handler(async ({ context, input }) =>
        (await api.publishPost.execute(signedIn(context.api), input)).toJSON(),
      ),
      unpublish: impl.posts.unpublish.handler(async ({ context, input }) =>
        (
          await api.unpublishPost.execute(signedIn(context.api), input)
        ).toJSON(),
      ),
    },
    subscribers: {
      subscribe: impl.subscribers.subscribe.handler(
        async ({ context, input }) =>
          (await api.subscribeToPosts.execute(context.api, input)).toJSON(),
      ),
    },
  });
}

export type ApiApp = ReturnType<typeof createApiApp>;
