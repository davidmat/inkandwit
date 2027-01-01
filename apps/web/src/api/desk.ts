/** The calls of the API for the Writing desk: pitches and drafts. */
import { unwrap } from "@library/api-client";
import {
  type CreateDraft,
  Draft,
  DraftList,
  type DraftUpdate,
  Pitch,
  PitchList,
} from "@library/schema";
import { type Core, json, outlivesPage } from "./core";

export interface DeskApi {
  /** The Writing desk: pitches the Librarian has checked. */
  pitches(): Promise<PitchList>;
  dismissPitch(id: string): Promise<Pitch>;
  /** Asks the Publicist for a pitch's starter draft and waits for it. */
  requestDraft(pitchId: string): Promise<Draft>;
  drafts(): Promise<DraftList>;
  draft(id: string): Promise<Draft>;
  /** With a `key`, a draft asked for again because no answer came is still made once. */
  createDraft(draft: CreateDraft, key?: string): Promise<Draft>;
  updateDraft(id: string, update: DraftUpdate): Promise<Draft>;
  deleteDraft(id: string): Promise<void>;
  /** Marks a draft published with its link, or (null) takes that back. */
  publishDraft(id: string, url: string | null): Promise<Draft>;
}

export const deskApi = ({ client, id }: Core): DeskApi => ({
  async pitches() {
    return PitchList.parse(await unwrap(client.GET("/pitches")));
  },
  async dismissPitch(pitchId) {
    return Pitch.parse(await unwrap(client.POST("/pitches/{id}/dismiss", id(pitchId))));
  },
  async requestDraft(pitchId) {
    return Draft.parse(await unwrap(client.POST("/pitches/{id}/draft", id(pitchId))));
  },
  async drafts() {
    return DraftList.parse(await unwrap(client.GET("/drafts")));
  },
  async draft(draftId) {
    return Draft.parse(await unwrap(client.GET("/drafts/{id}", id(draftId))));
  },
  async createDraft(draft, key) {
    const headers = key ? { "Idempotency-Key": key } : {};
    return Draft.parse(await unwrap(client.POST("/drafts", { body: json(draft), headers })));
  },
  async updateDraft(draftId, update) {
    return Draft.parse(
      await unwrap(
        client.PATCH("/drafts/{id}", {
          ...id(draftId),
          body: json(update),
          keepalive: outlivesPage(update),
        }),
      ),
    );
  },
  async deleteDraft(draftId) {
    await unwrap(client.DELETE("/drafts/{id}", id(draftId)));
  },
  async publishDraft(draftId, url) {
    return Draft.parse(
      await unwrap(
        url === null
          ? client.DELETE("/drafts/{id}/publish", id(draftId))
          : client.POST("/drafts/{id}/publish", { ...id(draftId), body: { url } }),
      ),
    );
  },
});
