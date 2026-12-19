-- A dump of the schema, as pg_dump writes it: the foreign key and what a delete does come after the tables.
CREATE TABLE public.revisions (
    id uuid NOT NULL,
    "documentId" uuid
);

ALTER TABLE ONLY public.revisions
    ADD CONSTRAINT "revisions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES public.documents(id) ON DELETE CASCADE;
