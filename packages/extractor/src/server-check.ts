// Compile-time check that server.d.ts matches the implementation it describes.

import * as Implemented from "./index";
import type * as Declared from "./server";

export const extract: typeof Declared.extract = Implemented.extract;
export const STAGES: typeof Declared.STAGES = Implemented.STAGES;
export const botWall: typeof Declared.botWall = Implemented.botWall;
export const blockedText: typeof Declared.blockedText = Implemented.blockedText;
export const visibleText: typeof Declared.visibleText = Implemented.visibleText;
export const isShortPage: typeof Declared.isShortPage = Implemented.isShortPage;
export const repairInput: typeof Declared.repairInput = Implemented.repairInput;
export const REPAIR_INPUT_LIMIT: typeof Declared.REPAIR_INPUT_LIMIT =
  Implemented.REPAIR_INPUT_LIMIT;
export const markdownToBlocks: typeof Declared.markdownToBlocks = Implemented.markdownToBlocks;
export const feedBlocks: typeof Declared.feedBlocks = Implemented.feedBlocks;
export const EMBED_HOSTS: typeof Declared.EMBED_HOSTS = Implemented.EMBED_HOSTS;
export const blockWords: typeof Declared.blockWords = Implemented.blockWords;
export const withRoomForDrawings: typeof Declared.withRoomForDrawings =
  Implemented.withRoomForDrawings;
export const EXTRACTOR_VERSION: typeof Declared.EXTRACTOR_VERSION = Implemented.EXTRACTOR_VERSION;
export const renderXCapture: typeof Declared.renderXCapture = Implemented.renderXCapture;
export const postTitle: typeof Declared.postTitle = Implemented.postTitle;
export const xSize: typeof Declared.xSize = Implemented.xSize;
export const xVideoHtml: typeof Declared.xVideoHtml = Implemented.xVideoHtml;
export const xPostCheck: Declared.XPostData = {} as Implemented.XPostData;
export const xPostBack: Implemented.XPostData = {} as Declared.XPostData;

import * as Documents from "./documents";
import type * as DeclaredDocuments from "./documents.d";

export const extractPdf: typeof DeclaredDocuments.extractPdf = Documents.extractPdf;
export const extractEpub: typeof DeclaredDocuments.extractEpub = Documents.extractEpub;
export const findMedia: typeof DeclaredDocuments.findMedia = Documents.findMedia;
export const PDF_EXTRACTOR: typeof DeclaredDocuments.PDF_EXTRACTOR = Documents.PDF_EXTRACTOR;
export const EPUB_EXTRACTOR: typeof DeclaredDocuments.EPUB_EXTRACTOR = Documents.EPUB_EXTRACTOR;
