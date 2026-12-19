import { IsNotEmpty, IsOptional, MaxLength } from 'class-validator';

export class CreateNoteDto {
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  body?: string;
}
