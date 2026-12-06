<?php
namespace App\Http\Controllers;
use App\Http\Requests\CreateUser;
use App\Http\Resources\UserResource;
class UserController {
    public function index(): UserResource {
        return new UserResource([]);
    }
    public function store(CreateUser $request): UserResource {
        return new UserResource($request);
    }
}
