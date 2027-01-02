import { describeUsersRepositoryContract } from "@/test/contracts/users-repository.contract";
import { InMemoryUsersRepository } from "./in-memory-users.repository";

describeUsersRepositoryContract(
  "InMemoryUsersRepository",
  () => new InMemoryUsersRepository()
);
